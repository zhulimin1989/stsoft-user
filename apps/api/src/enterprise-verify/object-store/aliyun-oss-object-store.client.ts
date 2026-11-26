import type OSS from 'ali-oss';
import type { ObjectStoreClient, ObjectStoreConfig, PutObjectInput } from './object-store.types';

export class AliyunOssObjectStoreClient implements ObjectStoreClient {
  readonly provider = 'aliyun_oss' as const;
  private client: OSS | null = null;

  constructor(private readonly config: ObjectStoreConfig) {}

  async putObject(input: PutObjectInput): Promise<void> {
    const oss = await this.getClient();
    await oss.put(input.key, input.body, {
      headers: {
        'Content-Type': input.contentType,
        ...(input.filename
          ? { 'Content-Disposition': `attachment; filename="${input.filename}"` }
          : {}),
      },
    });
  }

  async deleteObject(key: string): Promise<void> {
    const oss = await this.getClient();
    await oss.delete(key);
  }

  async readObject(key: string): Promise<Buffer> {
    const oss = await this.getClient();
    const res = await oss.get(key);
    const content = res.content as Buffer | Uint8Array | string;
    if (Buffer.isBuffer(content)) return content;
    return Buffer.from(content);
  }

  async getDownloadUrl(key: string, expiresInSeconds: number): Promise<string> {
    const oss = await this.getClient();
    return oss.signatureUrl(key, { expires: expiresInSeconds, method: 'GET' });
  }

  private async getClient(): Promise<OSS> {
    if (this.client) return this.client;
    const mod = await import('ali-oss');
    const OSSClient = mod.default ?? mod;
    if (!this.config.credentials) {
      throw new Error('aliyun oss credentials are required');
    }
    this.client = new OSSClient({
      bucket: this.config.bucket,
      region: this.config.region,
      endpoint: this.config.endpoint,
      accessKeyId: this.config.credentials.accessKeyId,
      accessKeySecret: this.config.credentials.secretAccessKey,
      secure: this.config.endpoint ? this.config.endpoint.startsWith('https://') : true,
    });
    return this.client;
  }
}
