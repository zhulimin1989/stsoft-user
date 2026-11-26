import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

/**
 * 字段级确定性加密（AES-256-CBC + HMAC-derived IV）。
 *
 * 同一明文 → 同一密文，保证 DB 层 @unique 约束仍能工作；
 * IV 随密文一起存储（base64 编码），解密时无需原始明文。
 *
 * 密钥来源：env `EMAIL_PHONE_ENCRYPTION_KEY`（64 hex = 32 字节 AES-256 密钥）。
 * 缺密钥时退化为透传（明文读写），方便本地开发不设密钥也能跑。
 */
@Injectable()
export class CryptoService {
  /**
   * This value is part of the persisted blind-index format. Changing it
   * requires a versioned re-index migration; it must never be reused for a
   * different kind of identifier.
   */
  private static readonly PHONE_LOOKUP_DOMAIN = Buffer.from(
    'ruidong:user-phone:v1\0',
    'utf8',
  );

  private readonly logger = new Logger(CryptoService.name);
  private readonly encKey: Buffer | null;
  private readonly phoneLookupHmacKey: Buffer | null;
  private readonly hkdfInfoEnc: Buffer;
  private readonly hkdfInfoIv: Buffer;

  constructor(private readonly config: ConfigService) {
    const hex = (this.config.get<string>('EMAIL_PHONE_ENCRYPTION_KEY') ?? '').trim();
    if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) {
      this.encKey = Buffer.from(hex, 'hex');
    } else {
      this.encKey = null;
      if (hex) {
        this.logger.warn('EMAIL_PHONE_ENCRYPTION_KEY 格式无效（需 64 hex），将退化为明文存储');
      } else {
        this.logger.warn('EMAIL_PHONE_ENCRYPTION_KEY 未设置，邮箱/手机号将以明文存储');
      }
    }

    const phoneLookupHex = (
      this.config.get<string>('PHONE_LOOKUP_HMAC_KEY') ?? ''
    ).trim();
    const phoneLookupKeyIsValid = /^[0-9a-fA-F]{64}$/.test(phoneLookupHex);
    const reusesEncryptionKey = Boolean(
      phoneLookupKeyIsValid
      && this.encKey
      && phoneLookupHex.toLowerCase() === hex.toLowerCase(),
    );
    if (phoneLookupKeyIsValid && !reusesEncryptionKey) {
      this.phoneLookupHmacKey = Buffer.from(phoneLookupHex, 'hex');
    } else {
      this.phoneLookupHmacKey = null;
      if (reusesEncryptionKey) {
        this.logger.warn('PHONE_LOOKUP_HMAC_KEY 必须使用独立密钥，不可复用字段加密密钥');
      } else if (phoneLookupHex) {
        this.logger.warn('PHONE_LOOKUP_HMAC_KEY 格式无效（需 64 hex），手机号盲索引不可用');
      } else {
        this.logger.warn('PHONE_LOOKUP_HMAC_KEY 未设置，手机号盲索引不可用');
      }
    }
    // HKDF info 字符串用于从主密钥派生加密密钥和 IV 密钥
    this.hkdfInfoEnc = Buffer.from('raytone.email-phone.enc');
    this.hkdfInfoIv = Buffer.from('raytone.email-phone.iv');
  }

  /** 是否已启用加密（有密钥）。 */
  get enabled(): boolean {
    return this.encKey !== null;
  }

  /** 是否配置了独立的手机号盲索引密钥。 */
  get phoneLookupEnabled(): boolean {
    return this.phoneLookupHmacKey !== null;
  }

  /**
   * 为已规范化的中国大陆手机号生成不可逆、可唯一索引的稳定键。
   *
   * 使用独立密钥和带版本的域分隔，避免与字段加密密钥或其他 HMAC
   * 场景耦合。调用方必须先通过 normalizeMainlandPhone 校验并规范化。
   */
  phoneLookupKey(canonicalPhone: string): string {
    if (!this.phoneLookupHmacKey) {
      throw new Error('PHONE_LOOKUP_HMAC_KEY is not configured');
    }
    if (!/^1[3-9]\d{9}$/.test(canonicalPhone)) {
      throw new Error('phoneLookupKey requires a canonical mainland phone');
    }
    return crypto
      .createHmac('sha256', this.phoneLookupHmacKey)
      .update(CryptoService.PHONE_LOOKUP_DOMAIN)
      .update(canonicalPhone, 'utf8')
      .digest('hex');
  }

  /**
   * 加密。相同 plaintext 总是产生相同 ciphertext（确定性的）。
   * 返回 base64(iv + ciphertext)，可直接存入 VARCHAR。
   */
  encrypt(plaintext: string): string {
    if (!this.encKey) return plaintext;

    const { cipherKey, ivKey } = this.deriveKeys();
    // 确定性 IV：同一明文 → 同一 IV → 同一密文
    const iv = this.deterministicIv(ivKey, plaintext);
    const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    // 存储格式：iv (16) + ciphertext
    return Buffer.concat([iv, encrypted]).toString('base64');
  }

  /**
   * 解密。stored 为 `encrypt()` 产出的 base64。
   * 若存的是明文（退化为空密钥时），直接返回。
   */
  decrypt(stored: string | null): string | null {
    if (stored == null) return null;
    if (!this.encKey) return stored;

    try {
      const raw = Buffer.from(stored, 'base64');
      if (raw.length < 17) return stored; // 太短不可能是合法密文，原样返回（兼容旧明文）

      const iv = raw.subarray(0, 16);
      const ciphertext = raw.subarray(16);

      const { cipherKey } = this.deriveKeys();
      const decipher = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // 解密失败大概率是旧明文数据，原样返回
      return stored;
    }
  }

  private deriveKeys(): { cipherKey: Buffer; ivKey: Buffer } {
    // 使用 HKDF-SHA256 从一个主密钥派生两个子密钥
    const master = this.encKey!;
    const cipherKey = Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), this.hkdfInfoEnc, 32));
    const ivKey = Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), this.hkdfInfoIv, 32));
    return { cipherKey, ivKey };
  }

  private deterministicIv(ivKey: Buffer, plaintext: string): Buffer {
    return crypto.createHmac('sha256', ivKey).update(plaintext, 'utf8').digest().subarray(0, 16);
  }
}
