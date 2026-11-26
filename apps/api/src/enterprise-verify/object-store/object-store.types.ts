// 企业实名营业执照对象存储抽象。风格参考 codesphere-billing 的 object-store，但**不复用其代码/桶**，
// 使用独立 env 前缀 ENTERPRISE_VERIFY_*（见 M0 §10.8-④）。

export type ObjectStoreProvider = 'aliyun_oss' | 's3' | 'local';

export interface ObjectStoreCredentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ObjectStoreConfig {
  provider: ObjectStoreProvider;
  bucket: string;
  region: string;
  endpoint?: string;
  keyPrefix?: string;
  credentials?: ObjectStoreCredentials;
  forcePathStyle?: boolean;
  /** local provider：文件落盘根目录（默认 os.tmpdir()/enterprise-verify）。 */
  localRoot?: string;
}

export interface PutObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
  filename?: string;
}

export interface ObjectStoreClient {
  readonly provider: ObjectStoreProvider;
  putObject(input: PutObjectInput): Promise<void>;
  deleteObject(key: string): Promise<void>;
  readObject(key: string): Promise<Buffer>;
  /** 短时效下载 URL（signed）。local provider 返回内部占位 URL（仅测试/联调）。 */
  getDownloadUrl(key: string, expiresInSeconds: number): Promise<string>;
}
