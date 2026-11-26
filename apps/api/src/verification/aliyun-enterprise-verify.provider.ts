import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenApi, * as $OpenApi from '@alicloud/openapi-client';
import * as $Util from '@alicloud/tea-util';
import {
  EnterpriseVerifyInput,
  EnterpriseVerifyOutcome,
  EnterpriseVerifyProvider,
  EnterpriseVerifyResult,
} from './enterprise-verify.provider';

/**
 * 阿里云企业二要素核验 provider（EntElementVerifyV2 / 2022-11-25 / cloudauth.aliyuncs.com，见 M0 §10.2.7）。
 *
 * mock 模式仅在 ENTERPRISE_VERIFY_MOCK=true 时启用；真实模式配置不齐一律 fail-closed，不假通过。
 *
 * 安全：仅在核验调用时透传企业名/uscc 给阿里云，绝不落库原始 payload、绝不打日志。
 */
@Injectable()
export class AliyunEnterpriseVerifyProvider implements EnterpriseVerifyProvider {
  private readonly logger = new Logger(AliyunEnterpriseVerifyProvider.name);

  constructor(private readonly config: ConfigService) {}

  private env(key: string): string | undefined {
    const raw = this.config.get<string>(key);
    const trimmed = raw?.trim();
    return trimmed ? trimmed : undefined;
  }

  /** AK/SK + SceneCode 是否齐备（action/version/endpoint 有 EntElementVerifyV2 默认值）。 */
  get realConfigured(): boolean {
    return Boolean(
      this.env('ALIYUN_VERIFY_ACCESS_KEY_ID') &&
        this.env('ALIYUN_VERIFY_ACCESS_KEY_SECRET') &&
        this.env('ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE'),
    );
  }

  private get mockEnabled(): boolean {
    return this.env('ENTERPRISE_VERIFY_MOCK') === 'true';
  }

  /** 供入口 capability fail-closed；真实凭据或显式测试 mock 二者之一必须就绪。 */
  get ready(): boolean {
    return this.realConfigured || this.mockEnabled;
  }

  async verifyEnterprise(input: EnterpriseVerifyInput): Promise<EnterpriseVerifyResult> {
    if (this.mockEnabled) return this.mockVerify(input);
    if (!this.realConfigured) return this.notConfigured(input);
    return this.realVerify(input);
  }

  private mockVerify(input: EnterpriseVerifyInput): EnterpriseVerifyResult {
    const outcome = (this.env('ENTERPRISE_VERIFY_MOCK_OUTCOME') ||
      'consistent') as EnterpriseVerifyOutcome;
    const bizCode =
      outcome === 'consistent' ? '1' : outcome === 'inconsistent' ? '2' : outcome === 'not_found' ? '3' : undefined;
    this.logger.warn(
      `企业二要素 mock 返回 outcome=${outcome}（未配真实凭据或 ENTERPRISE_VERIFY_MOCK=true）merchantBizId=${input.merchantBizId}`,
    );
    return { outcome, bizCode, merchantBizId: input.merchantBizId, providerLatencyMs: 0 };
  }

  private notConfigured(input: EnterpriseVerifyInput): EnterpriseVerifyResult {
    this.logger.error(
      `企业二要素真实核验配置缺失（需 AK/SK + SceneCode），已拒绝 merchantBizId=${input.merchantBizId}`,
    );
    return { outcome: 'not_configured', merchantBizId: input.merchantBizId, providerLatencyMs: 0 };
  }

  private async realVerify(input: EnterpriseVerifyInput): Promise<EnterpriseVerifyResult> {
    const action = this.env('ALIYUN_VERIFY_ENTERPRISE_ACTION') || 'EntElementVerifyV2';
    const version = this.env('ALIYUN_VERIFY_ENTERPRISE_API_VERSION') || '2022-11-25';
    const endpoint = this.env('ALIYUN_VERIFY_ENTERPRISE_ENDPOINT') || 'cloudauth.aliyuncs.com';
    const sceneCode = this.env('ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE');

    const query: Record<string, string> = {
      SceneCode: String(sceneCode),
      MerchantBizId: input.merchantBizId,
      MerchantUserId: input.merchantUserId,
      UserAuthorization: '1',
      InfoVerifyType: 'ENT_2META',
      EntName: input.enterpriseName,
      LicenseNo: input.uscc, // 把占位 EntCode 改为 LicenseNo=uscc（M0 §10.2.7）
    };

    const cfg = new $OpenApi.Config({
      accessKeyId: this.env('ALIYUN_VERIFY_ACCESS_KEY_ID'),
      accessKeySecret: this.env('ALIYUN_VERIFY_ACCESS_KEY_SECRET'),
    });
    cfg.endpoint = endpoint;
    const params = new $OpenApi.Params({
      action,
      version,
      protocol: 'HTTPS',
      method: 'POST',
      authType: 'AK',
      style: 'RPC',
      pathname: '/',
      reqBodyType: 'formData',
      bodyType: 'json',
    });
    const request = new $OpenApi.OpenApiRequest({ query });
    const runtime = new $Util.RuntimeOptions({});

    const startedAt = Date.now();
    try {
      const client = new OpenApi(cfg);
      const res = (await client.callApi(params, request, runtime)) as {
        body?: Record<string, unknown>;
      };
      const latency = Date.now() - startedAt;
      return this.interpret(res?.body ?? {}, input.merchantBizId, latency);
    } catch (err) {
      const latency = Date.now() - startedAt;
      const message = (err as Error)?.message ?? String(err);
      // 不带明文参数记录；区分限流/欠费与一般不可用。
      const quota = /throttl|quota|欠费|arrear|limit exceeded|FlowLimit/i.test(message);
      this.logger.warn(`企业二要素调用失败 action=${action}: ${message}`);
      return {
        outcome: quota ? 'provider_quota_exhausted' : 'provider_unavailable',
        merchantBizId: input.merchantBizId,
        providerLatencyMs: latency,
      };
    }
  }

  /** 解释阿里云返回：Code=Success + Result.BizCode 1/2/3（见 M0 §10.2.7）。 */
  private interpret(
    body: Record<string, unknown>,
    merchantBizId: string,
    latency: number,
  ): EnterpriseVerifyResult {
    const code = String((body.Code ?? body.code ?? '') as string);
    const success = !code || code === 'Success' || code === '200' || code.toUpperCase() === 'OK';
    const result = (body.Result ?? body.ResultObject ?? body.result ?? body) as Record<string, unknown>;
    const bizCode = String(
      (result.BizCode ?? result.Bizcode ?? result.bizCode ?? '') as string,
    );

    if (!success) {
      return {
        outcome: 'provider_unavailable',
        bizCode: bizCode || undefined,
        merchantBizId,
        providerLatencyMs: latency,
      };
    }

    let outcome: EnterpriseVerifyOutcome;
    if (bizCode === '1') outcome = 'consistent';
    else if (bizCode === '2') outcome = 'inconsistent';
    else if (bizCode === '3') outcome = 'not_found';
    else outcome = 'provider_unavailable';

    return { outcome, bizCode: bizCode || undefined, merchantBizId, providerLatencyMs: latency };
  }
}
