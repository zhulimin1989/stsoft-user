import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenApi, * as $OpenApi from '@alicloud/openapi-client';
import * as $Util from '@alicloud/tea-util';

/**
 * 阿里云「实人认证 / 信息核验」服务端核验封装（与登录身份源无关）。
 * - 个人：身份二要素核验（姓名 + 身份证号 是否一致）。
 * - 企业：企业二要素核验（企业名称 + 统一社会信用代码 是否一致）。
 *
 * 用通用 OpenAPI（tea）客户端发 RPC，action/version/endpoint 走 env 可调，
 * 以便对照官方文档（https://help.aliyun.com/zh/id-verification/information-verification/）
 * 与 OpenAPI Explorer 校准——拿到 AK/SK 后联调时只需改 env / 本文件常量，无需改调用方。
 *
 * 安全：仅在核验调用时透传姓名/证件号给阿里云，绝不落库明文、绝不打日志；
 * 调用方（VerificationService）只持久化脱敏字段。未配置 AK/SK 时真实核验直接报错，绝不放行。
 */
@Injectable()
export class AliyunVerifyService {
  private readonly logger = new Logger(AliyunVerifyService.name);

  constructor(private readonly config: ConfigService) {}

  /** AK/SK 是否齐备（缺则真实模式拒绝，不静默通过）。 */
  get configured(): boolean {
    return Boolean(
      this.config.get<string>('ALIYUN_VERIFY_ACCESS_KEY_ID') &&
        this.config.get<string>('ALIYUN_VERIFY_ACCESS_KEY_SECRET'),
    );
  }

  /** 个人身份二要素核验（内地居民二代身份证）：姓名 + 身份证号一致 → true。 */
  async verifyPersonal(realName: string, idCard: string): Promise<boolean> {
    // 实人认证 Id2MetaVerify（v2019-03-07）：参数为 ParamType/UserName/IdentifyNum，
    // 返回 Code='200' + ResultObject.BizCode（1=一致 2=不一致 3=查无记录）。
    const action = this.config.get<string>('ALIYUN_VERIFY_PERSONAL_ACTION') || 'Id2MetaVerify';
    return this.runVerify(action, {
      ParamType: 'normal',
      UserName: realName,
      IdentifyNum: idCard,
    });
  }

  /**
   * 港澳台居民核验：姓名 + 港澳台居民居住证号一致 → true。
   *
   * 合规口径：港澳居民来往内地通行证（回乡证）、台湾居民来往大陆通行证（台胞证）属出入境证件，
   * 按国家移民局《出入境证件身份认证管理办法（试行）》不支持商业化核验；可合规核验的是
   * 「港澳台居民居住证」（18 位）。阿里云 Id2MetaVerify 已支持港澳台居民居住证，与内地
   * 二代身份证共用同一 action。
   */
  async verifyPersonalHmt(realName: string, certNo: string): Promise<boolean> {
    const action = this.config.get<string>('ALIYUN_VERIFY_PERSONAL_ACTION') || 'Id2MetaVerify';
    return this.runVerify(action, {
      ParamType: 'normal',
      UserName: realName,
      IdentifyNum: certNo,
    });
  }

  /** 企业二要素核验：企业名称 + 统一社会信用代码一致 → true。 */
  async verifyEnterprise(enterpriseName: string, uscc: string): Promise<boolean> {
    // 企业核验 action 需对照文档确认（实人认证企业要素验证 / 号码百科）；未配置则报错不放行。
    const action = this.config.get<string>('ALIYUN_VERIFY_ENTERPRISE_ACTION');
    if (!action) {
      throw new BadRequestException('企业实名核验尚未配置（缺 ALIYUN_VERIFY_ENTERPRISE_ACTION）');
    }
    return this.runVerify(action, {
      // 参数名以文档为准（占位 EntName/EntCode），联调时校准。
      EntName: enterpriseName,
      EntCode: uscc,
    });
  }

  private buildClient(): OpenApi {
    const cfg = new $OpenApi.Config({
      accessKeyId: this.config.get<string>('ALIYUN_VERIFY_ACCESS_KEY_ID'),
      accessKeySecret: this.config.get<string>('ALIYUN_VERIFY_ACCESS_KEY_SECRET'),
    });
    cfg.endpoint =
      this.config.get<string>('ALIYUN_VERIFY_ENDPOINT') || 'cloudauth.aliyuncs.com';
    return new OpenApi(cfg);
  }

  private async runVerify(action: string, query: Record<string, string>): Promise<boolean> {
    if (!this.configured) {
      throw new BadRequestException('阿里云实名核验未配置（缺 AccessKey）');
    }
    const version = this.config.get<string>('ALIYUN_VERIFY_API_VERSION') || '2019-03-07';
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

    try {
      const client = this.buildClient();
      const res = (await client.callApi(params, request, runtime)) as {
        body?: Record<string, unknown>;
      };
      return this.interpretConsistent(res?.body ?? {});
    } catch (err) {
      // 不带明文参数地记录错误
      this.logger.warn(`阿里云实名核验调用失败 action=${action}: ${(err as Error).message}`);
      throw new BadRequestException('实名核验服务暂不可用，请稍后重试');
    }
  }

  /**
   * 解释核验结果是否「一致」。阿里云二要素核验常见返回：
   *   Code='200' 且 ResultObject.Bizcode='1'（1=一致, 2=不一致, 3=未查得）。
   * 不同接口字段略有差异 —— 防御性兼容若干常见形态；联调时按实际返回收敛。
   */
  private interpretConsistent(body: Record<string, unknown>): boolean {
    const code = String((body.Code ?? body.code ?? '') as string);
    if (code && code !== '200' && code.toUpperCase() !== 'OK') return false;

    const result = (body.ResultObject ?? body.resultObject ?? body) as Record<string, unknown>;
    const biz = String(
      (result.Bizcode ?? result.bizCode ?? result.BizCode ?? result.IsConsistent ?? '') as string,
    );
    // Bizcode/BizCode: '1'=一致；号码百科 IsConsistent: '1'=一致。
    return biz === '1';
  }
}
