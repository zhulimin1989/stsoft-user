import { ConfigService } from '@nestjs/config';
import { CryptoService } from './crypto.service';

function createService(values: Record<string, string | undefined>): CryptoService {
  return new CryptoService(
    {
      get: <T = string>(name: string): T | undefined => values[name] as T | undefined,
    } as ConfigService,
  );
}

describe('CryptoService phone lookup key', () => {
  it('matches the versioned, domain-separated HMAC-SHA256 fixed vector', () => {
    const service = createService({
      PHONE_LOOKUP_HMAC_KEY: '00'.repeat(32),
    });

    expect(service.phoneLookupEnabled).toBe(true);
    expect(service.phoneLookupKey('13800138000')).toBe(
      'f9d09c9335db786b22a5fa9db5a93886e438f8cb7c1a3e59c25d43465de92fcf',
    );
  });

  it('uses a key independent from the reversible field-encryption key', () => {
    const lookupKey = '11'.repeat(32);
    const first = createService({
      PHONE_LOOKUP_HMAC_KEY: lookupKey,
      EMAIL_PHONE_ENCRYPTION_KEY: '22'.repeat(32),
    });
    const second = createService({
      PHONE_LOOKUP_HMAC_KEY: lookupKey,
      EMAIL_PHONE_ENCRYPTION_KEY: '33'.repeat(32),
    });

    expect(first.phoneLookupKey('13800138000')).toBe(
      second.phoneLookupKey('13800138000'),
    );
    expect(first.phoneLookupKey('13900139000')).not.toBe(
      first.phoneLookupKey('13800138000'),
    );
  });

  it.each([
    undefined,
    '',
    'not-hex',
    'ab'.repeat(31),
    'gg'.repeat(32),
  ])('fails closed when the dedicated HMAC key is absent or invalid (%s)', (key) => {
    const service = createService({ PHONE_LOOKUP_HMAC_KEY: key });

    expect(service.phoneLookupEnabled).toBe(false);
    expect(() => service.phoneLookupKey('13800138000')).toThrow(
      'PHONE_LOOKUP_HMAC_KEY is not configured',
    );
  });

  it('rejects reuse of the reversible field-encryption key', () => {
    const reusedKey = '55'.repeat(32);
    const service = createService({
      EMAIL_PHONE_ENCRYPTION_KEY: reusedKey,
      PHONE_LOOKUP_HMAC_KEY: reusedKey,
    });

    expect(service.phoneLookupEnabled).toBe(false);
    expect(() => service.phoneLookupKey('13800138000')).toThrow(
      'PHONE_LOOKUP_HMAC_KEY is not configured',
    );
  });

  it.each([
    '1380013800',
    '+8613800138000',
    '8613800138000',
    '12800138000',
    '138 0013 8000',
  ])('rejects non-canonical input before hashing (%s)', (phone) => {
    const service = createService({
      PHONE_LOOKUP_HMAC_KEY: '44'.repeat(32),
    });

    expect(() => service.phoneLookupKey(phone)).toThrow(
      'phoneLookupKey requires a canonical mainland phone',
    );
  });
});

describe('CryptoService legacy field compatibility', () => {
  it('decrypts ciphertext while continuing to accept historical plaintext', () => {
    const service = createService({
      EMAIL_PHONE_ENCRYPTION_KEY: '66'.repeat(32),
    });
    const plaintext = '+86 138-0013-8000';
    const ciphertext = service.encrypt(plaintext);

    expect(ciphertext).not.toBe(plaintext);
    expect(service.decrypt(ciphertext)).toBe(plaintext);
    expect(service.decrypt(plaintext)).toBe(plaintext);
  });
});
