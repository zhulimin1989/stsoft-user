import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ObjectStoreClient, ObjectStoreConfig, PutObjectInput } from './object-store.types';

/**
 * 本地文件系统对象存储（default fallback + 测试/联调 mock）。
 * 生产接入阿里云 OSS / S3 时由 factory 选真实 client；本地/测试无需 OSS 凭据即可跑通上传→落库→signed URL 链路。
 * signed URL 为内部占位（file:// 风格 + 过期戳），仅供 mock 断言，绝不外发。
 */
export class LocalObjectStoreClient implements ObjectStoreClient {
  readonly provider = 'local' as const;
  private readonly root: string;

  constructor(private readonly config: ObjectStoreConfig) {
    this.root = config.localRoot || path.join(os.tmpdir(), 'enterprise-verify');
  }

  private resolve(key: string): string {
    // 防目录穿越：规范化后必须仍在 root 下。
    const safeKey = key.replace(/\\+/g, '/').replace(/^\/+/, '');
    const full = path.resolve(this.root, safeKey);
    const rootResolved = path.resolve(this.root);
    if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) {
      throw new Error('invalid object key');
    }
    return full;
  }

  async putObject(input: PutObjectInput): Promise<void> {
    const full = this.resolve(input.key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, input.body);
    await fs.writeFile(
      `${full}.meta.json`,
      JSON.stringify({ contentType: input.contentType, filename: input.filename ?? null }),
    );
  }

  async deleteObject(key: string): Promise<void> {
    const full = this.resolve(key);
    await fs.rm(full, { force: true });
    await fs.rm(`${full}.meta.json`, { force: true });
  }

  async readObject(key: string): Promise<Buffer> {
    return fs.readFile(this.resolve(key));
  }

  async getDownloadUrl(key: string, expiresInSeconds: number): Promise<string> {
    const expiresAt = Date.now() + Math.max(1, expiresInSeconds) * 1000;
    const sig = createHash('sha256').update(`${key}:${expiresAt}`).digest('hex').slice(0, 16);
    // 内部占位 URL（local provider 无真实签名端点）。
    return `local://${this.config.bucket || 'enterprise-verify'}/${key}?expires=${expiresAt}&sig=${sig}`;
  }
}
