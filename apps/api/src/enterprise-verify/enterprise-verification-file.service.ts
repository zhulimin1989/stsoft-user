import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { enterpriseFileMaxBytes, safeEnterpriseFilename, validateEnterpriseFile } from './enterprise-file-policy';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStoreFactory } from './object-store/object-store.factory';
import type { ObjectStoreClient } from './object-store/object-store.types';

/** 错误码（对齐 M0 §10.3）。 */
export const LICENSE_REQUIRED = 'license_required';
export const LICENSE_INVALID_TYPE = 'license_invalid_type';
export const LICENSE_TOO_LARGE = 'license_too_large';
export const LICENSE_MIME_MISMATCH = 'license_mime_mismatch';

const DEFAULT_SIGNED_URL_TTL_SECONDS = 300;

export interface UploadLicenseInput {
  userId: string;
  filename: string;
  contentType: string | undefined;
  body: Buffer;
}

export interface EnterpriseVerificationStoredFile {
  body: Buffer;
  contentType: string;
  filename: string;
  size: number;
}

/** 文件用途（kind）：营业执照 / 公对公转账截图。二者复用同一套 OSS 两阶段上传 + 校验。 */
export type EnterpriseFileKind = 'license' | 'payment_proof';

/**
 * 营业执照文件服务：multipart 接收 → MIME sniffing（magic bytes）→ 大小/类型校验 → sha256 → 落对象存储 → 落库。
 * 两阶段 object key（M0 §10.1.7 修正）：上传时无 verificationId，落 pending 前缀；submit 时再关联。
 * object key 属内部信息，绝不进日志、绝不出网（对外仅短时效 signed URL）。
 */
@Injectable()
export class EnterpriseVerificationFileService {
  private readonly logger = new Logger(EnterpriseVerificationFileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storeFactory: ObjectStoreFactory,
  ) {}

  private store(): ObjectStoreClient {
    return this.storeFactory.create();
  }

  private signedUrlTtl(): number {
    const raw = Number(this.config.get<string | number>('ENTERPRISE_VERIFY_SIGNED_URL_TTL_SECONDS'));
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : DEFAULT_SIGNED_URL_TTL_SECONDS;
  }

  private keyPrefix(): string {
    const raw = this.config.get<string>('ENTERPRISE_VERIFY_STORAGE_PREFIX')?.trim();
    return (raw || 'enterprise-verifications').replace(/\/+$/, '');
  }

  /**
   * 上传阶段：校验 + 落存储 + 落库（verificationId=null，pending 前缀）。返回 licenseFileId 供 submit 携带。
   */
  async uploadLicense(input: UploadLicenseInput): Promise<{ licenseFileId: string }> {
    const { fileId } = await this.uploadFile(input, 'license');
    return { licenseFileId: fileId };
  }

  /**
   * 上传阶段（转账截图）：与营业执照同一套校验 + OSS 两阶段上传，kind=payment_proof。
   * object key 前缀 `.../pending/{fileId}/payment.{ext}`（方案 §4.1(B)）。返回 { fileId }。
   */
  async uploadPaymentProof(input: UploadLicenseInput): Promise<{ fileId: string }> {
    const { fileId } = await this.uploadFile(input, 'payment_proof');
    return { fileId };
  }

  /**
   * 上传核心（营业执照 / 转账截图共用）：MIME sniffing + 大小/类型校验 → sha256 → 落 OSS → 落库。
   * kind 决定 object key 文件名与落库 kind；两阶段 key（此刻无 verificationId，落 pending 前缀）。
   */
  private async uploadFile(
    input: UploadLicenseInput,
    kind: EnterpriseFileKind,
  ): Promise<{ fileId: string }> {
    const { userId, body } = input;
    const validated = validateEnterpriseFile(input, enterpriseFileMaxBytes(this.config), false, kind === 'license' ? '营业执照' : '转账截图');
    const isLicense = kind === 'license';
    const fileId = randomUUID();
    const { sha256, contentType: sniffed, ext: normalizedExt } = validated;
    const baseName = isLicense ? 'license' : 'payment';
    // 两阶段 key：pending 前缀（此刻无 verificationId）。
    const objectKey = `${this.keyPrefix()}/${userId}/pending/${fileId}/${baseName}.${normalizedExt}`;

    await this.store().putObject({
      key: objectKey,
      body,
      contentType: sniffed,
      filename: `${baseName}.${normalizedExt}`,
    });

    await this.prisma.enterpriseVerificationFile.create({
      data: {
        id: fileId,
        userId,
        verificationId: null,
        kind,
        objectKey,
        sha256,
        contentType: sniffed,
        size: body.length,
        originalFilename: this.safeFilename(input.filename),
        status: 'active',
      },
    });

    // 不打 objectKey（内部信息）。
    this.logger.log(`enterprise file uploaded kind=${kind} user=${userId} file=${fileId} size=${body.length}`);
    return { fileId };
  }

  /**
   * submit 校验：fileId 必须属于当前 user + status=active（防借他人 fileId，M0 §10.1.7）。
   * expectedKind 传入时额外双向校验 kind（防营业执照/转账截图互相冒充，方案 §4.1(B)/Sec-2）。
   * 返回文件记录供 submit 编排回写。
   */
  async assertOwnedActiveFile(
    userId: string,
    fileId: string,
    expectedKind?: EnterpriseFileKind,
  ) {
    const file = await this.prisma.enterpriseVerificationFile.findUnique({
      where: { id: fileId },
    });
    if (!file || file.userId !== userId || file.status !== 'active') {
      throw this.err(LICENSE_REQUIRED, 400, '文件无效或不属于当前用户');
    }
    if (expectedKind && file.kind !== expectedKind) {
      throw this.err(LICENSE_REQUIRED, 400, '文件类型不符');
    }
    return file;
  }

  /** 标记文件 superseded（重新提交时旧转账截图/执照作废，不物理删除）。 */
  async supersedeFile(fileId: string): Promise<void> {
    await this.prisma.enterpriseVerificationFile.updateMany({
      where: { id: fileId, status: 'active' },
      data: { status: 'superseded' },
    });
  }

  /** 按 verificationId + kind 找最新 active 文件的 object key（admin 签发凭证 URL 用）。 */
  async findActiveObjectKey(
    verificationId: string,
    kind: EnterpriseFileKind,
  ): Promise<string | null> {
    const file = await this.prisma.enterpriseVerificationFile.findFirst({
      where: { verificationId, kind, status: 'active' },
      orderBy: { uploadedAt: 'desc' },
    });
    return file?.objectKey ?? null;
  }

  /**
   * 提交阶段：把文件关联到 verificationId（不物理移动对象，只补关联）。返回 license* 回写字段。
   */
  async linkFileToVerification(fileId: string, verificationId: string) {
    await this.prisma.enterpriseVerificationFile.update({
      where: { id: fileId },
      data: { verificationId },
    });
  }

  /** 生成短时效 signed URL（admin/internal license-url 用）。 */
  async signedUrlForKey(objectKey: string): Promise<string> {
    return this.store().getDownloadUrl(objectKey, this.signedUrlTtl());
  }

  /** 服务端代理查看敏感凭证：由 user-api 读取对象存储，避免浏览器直连 signed URL。 */
  async readStoredFile(
    objectKey: string,
    contentType?: string | null,
    filename?: string | null,
  ): Promise<EnterpriseVerificationStoredFile> {
    const body = await this.store().readObject(objectKey);
    return {
      body,
      contentType: contentType || 'application/octet-stream',
      filename: this.safeFilename(filename || objectKey.split('/').pop() || 'license'),
      size: body.length,
    };
  }

  private safeFilename(name: string): string {
    return safeEnterpriseFilename(name);
  }

  private err(code: string, status: number, message: string): HttpException {
    if (status === 413) return new PayloadTooLargeException({ code, message, data: null });
    if (status === 415) return new UnsupportedMediaTypeException({ code, message, data: null });
    return new BadRequestException({ code, message, data: null });
  }
}
