import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { EnterpriseSubjectKeyService } from './enterprise-subject-key.service';

describe('enterprise subject blind index', () => {
  const uscc = '91110000AAAAAAAAAA';
  const config = (values: Record<string, string>) => new ConfigService(values);
  it('normalizes historical variants and rejects invalid/confusable codes', () => {
    const service = new EnterpriseSubjectKeyService(config({}));
    expect(service.normalize(' 91110000aaaaaaaaaa ')).toBe(uscc);
    for (const value of [null, 18, '', '91I10000AAAAAAAAAA', '９1110000AAAAAAAAAA', '91110000aaaaaaaſaa', uscc.slice(1)]) expect(service.normalize(value)).toBeNull();
  });
  it('uses the frozen domain and independent key; never stores plaintext as key', () => {
    const service = new EnterpriseSubjectKeyService(config({ ENTERPRISE_USCC_HMAC_KEY: 'ab'.repeat(32) }));
    const expected = createHmac('sha256', Buffer.from('ab'.repeat(32), 'hex')).update('ruidong:enterprise-uscc:v1\0').update(uscc).digest('hex');
    expect(service.key(uscc)).toBe(expected);
    expect(service.key(uscc)).not.toBe(uscc);
    expect(() => service.key(uscc.toLowerCase())).toThrow('Canonical');
  });
  it.each(['', 'not-hex', 'aa'.repeat(31)])('fails closed for missing/invalid key %s', (key) => {
    expect(() => new EnterpriseSubjectKeyService(config({ ENTERPRISE_USCC_HMAC_KEY: key })).key(uscc)).toThrow('dedicated');
  });
  it.each(['PHONE_LOOKUP_HMAC_KEY', 'EMAIL_PHONE_ENCRYPTION_KEY'])('rejects reuse of %s', (other) => {
    expect(() => new EnterpriseSubjectKeyService(config({ ENTERPRISE_USCC_HMAC_KEY: 'ab'.repeat(32), [other]: 'AB'.repeat(32) })).key(uscc)).toThrow('dedicated');
  });
});
