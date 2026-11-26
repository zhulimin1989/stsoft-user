import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';

/** Persisted blind-index format; rotation requires an explicit reindex plan. */
@Injectable()
export class EnterpriseSubjectKeyService {
  constructor(private readonly config: ConfigService) {}
  normalize(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!/^[0-9A-Za-z]{18}$/.test(trimmed)) return null;
    const canonical = trimmed.toUpperCase();
    return /^[0-9A-HJ-NP-RTUWXY]{18}$/.test(canonical) ? canonical : null;
  }
  key(canonical: string): string {
    if (!/^[0-9A-HJ-NP-RTUWXY]{18}$/.test(canonical)) throw new Error('Canonical USCC required');
    const hex = (this.config.get<string>('ENTERPRISE_USCC_HMAC_KEY') ?? '').trim();
    const reused = ['EMAIL_PHONE_ENCRYPTION_KEY', 'PHONE_LOOKUP_HMAC_KEY'].some(
      (name) => (this.config.get<string>(name) ?? '').trim().toLowerCase() === hex.toLowerCase(),
    );
    if (!/^[0-9a-fA-F]{64}$/.test(hex) || reused) throw new Error('ENTERPRISE_USCC_HMAC_KEY requires a dedicated 64-hex key');
    return createHmac('sha256', Buffer.from(hex, 'hex'))
      .update('ruidong:enterprise-uscc:v1\0', 'utf8').update(canonical, 'utf8').digest('hex');
  }
}
