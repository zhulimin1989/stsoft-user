import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenApi, * as $OpenApi from '@alicloud/openapi-client';
import * as $Util from '@alicloud/tea-util';

/**
 * 阿里云验证码 2.0（V2 架构「服务端校验」）封装：发短信前的人机验证。
 * 前端拼图/滑块过验证后产出 captchaVerifyParam，交由本服务调用阿里云
 * VerifyIntelligentCaptcha 校验（参数原样透传，绝不改动，否则校验失败）。
 *
 * 复用与实名核验相同的通用 OpenAPI（tea）客户端，action/version/endpoint 走 env 可调。
 * 文档：https://www.alibabacloud.com/help/en/captcha/captcha2-0/user-guide/server-access
 *
 * 降级：未配置 AK/SK 或 SceneId 时直接放行（返回 true）并告警，便于本地/联调不被阻塞；
 * 配置齐全即真正校验（与 REALNAME_FAKE_PASS 同思路）。
 */
@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);

  constructor(private readonly config: ConfigService) {}

  /**
   * AK/SK 复用策略：优先用验证码专用 ALIYUN_CAPTCHA_*，缺省回退到实名核验的
   * ALIYUN_VERIFY_*（同一 RAM 子账号同时授了实名与验证码策略时无需重复配置）。
   */
  private get accessKeyId(): string | undefined {
    return (
      this.config.get<string>('ALIYUN_CAPTCHA_ACCESS_KEY_ID') ||
      this.config.get<string>('ALIYUN_VERIFY_ACCESS_KEY_ID')
    );
  }

  private get accessKeySecret(): string | undefined {
    return (
      this.config.get<string>('ALIYUN_CAPTCHA_ACCESS_KEY_SECRET') ||
      this.config.get<string>('ALIYUN_VERIFY_ACCESS_KEY_SECRET')
    );
  }

  /** AK/SK + SceneId 是否齐备（缺则降级放行，不阻塞发短信）。SceneId 为验证码产品独有，无回退。 */
  get configured(): boolean {
    return Boolean(
      this.accessKeyId &&
        this.accessKeySecret &&
        this.config.get<string>('ALIYUN_CAPTCHA_SCENE_ID'),
    );
  }

  /**
   * 未配置时是否放行：仅在显式 ALIYUN_CAPTCHA_BYPASS=true、或非生产环境时才放行（本地/联调便利）。
   * 生产环境漏配一律 fail-closed，避免静默把发码退化回「无人机验证裸奔」——宁可发码报错被立刻发现。
   */
  private get allowBypassWhenUnconfigured(): boolean {
    if (this.config.get<string>('ALIYUN_CAPTCHA_BYPASS') === 'true') return true;
    const isProduction =
      process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
    return !isProduction;
  }

  /**
   * 校验前端产出的 captchaVerifyParam。通过返回 true，否则 false。
   * 未配置时：非生产 / 显式 bypass 放行（true）；生产默认 fail-closed（false）。
   * 校验调用异常按「不通过」处理（fail-closed），避免异常被当作通过绕过。
   */
  async verify(captchaVerifyParam?: string): Promise<boolean> {
    if (!this.configured) {
      if (this.allowBypassWhenUnconfigured) {
        this.logger.warn('阿里云验证码未配置（缺 AK/SK 或 SceneId），非生产/显式 bypass，人机验证放行');
        return true;
      }
      this.logger.error('阿里云验证码未配置且未开启 ALIYUN_CAPTCHA_BYPASS：生产环境 fail-closed，拒绝发码');
      return false;
    }
    if (!captchaVerifyParam) {
      // 已开启校验但前端未带参数：判为不通过
      return false;
    }

    const version = this.config.get<string>('ALIYUN_CAPTCHA_API_VERSION') || '2023-03-05';
    const params = new $OpenApi.Params({
      action: 'VerifyIntelligentCaptcha',
      version,
      protocol: 'HTTPS',
      method: 'POST',
      authType: 'AK',
      style: 'RPC',
      pathname: '/',
      reqBodyType: 'formData',
      bodyType: 'json',
    });
    const request = new $OpenApi.OpenApiRequest({
      body: {
        SceneId: this.config.get<string>('ALIYUN_CAPTCHA_SCENE_ID'),
        // captchaVerifyParam 原样透传，任何改动都会导致校验失败
        CaptchaVerifyParam: captchaVerifyParam,
      },
    });
    const runtime = new $Util.RuntimeOptions({});

    try {
      const client = this.buildClient();
      const res = (await client.callApi(params, request, runtime)) as {
        body?: { Result?: { VerifyResult?: boolean; VerifyCode?: string } };
      };
      return res?.body?.Result?.VerifyResult === true;
    } catch (err) {
      // fail-closed：校验服务异常时不放行（不发短信），细节只进日志
      this.logger.warn(`阿里云验证码校验调用失败: ${(err as Error).message}`);
      return false;
    }
  }

  private buildClient(): OpenApi {
    const cfg = new $OpenApi.Config({
      accessKeyId: this.accessKeyId,
      accessKeySecret: this.accessKeySecret,
    });
    cfg.endpoint =
      this.config.get<string>('ALIYUN_CAPTCHA_ENDPOINT') || 'captcha.cn-shanghai.aliyuncs.com';
    return new OpenApi(cfg);
  }
}
