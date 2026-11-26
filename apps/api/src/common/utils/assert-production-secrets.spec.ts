import {
  checkProductionSecrets,
  assertProductionSecrets,
  PRODUCTION_SECRETS,
} from './assert-production-secrets';

function validProdEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    RUIDONG_SERVICE: 'api',
    JWT_SECRET: 'a'.repeat(64),
    ENCRYPTION_KEY: '0'.repeat(64), // 32 bytes hex
    API_KEY_HASH_SECRET: '1'.repeat(64), // HMAC-SHA256 key for user API key hashes
    SYNC_TOKEN: 'b'.repeat(64),
    ADMIN_TO_USER_TOKEN: 'c'.repeat(64),
    ADMIN_TO_USER_CONTEXT_SECRET: 'd'.repeat(64),
    BILLING_TO_USER_TOKEN: 'e'.repeat(64),
    USER_TO_BILLING_TOKEN: 'f'.repeat(64),
    DATABASE_URL: 'postgresql://u:p@host:5432/db?schema=public',
    REDIS_HOST: 'prod-redis.internal',
    // SENTRY_DSN intentionally absent — currently optional. Adding it would
    // hide regressions if we later flip it back to required.
  };
}

describe('checkProductionSecrets', () => {
  it('accepts a well-formed production env', () => {
    const { errors } = checkProductionSecrets(validProdEnv());
    expect(errors).toEqual([]);
  });

  it.each([
    ['JWT_SECRET', 'replace_with_64_hex_chars'],
    ['SYNC_TOKEN', 'changeme_shared_sync_secret'],
    ['ADMIN_TO_USER_TOKEN', 'replace_with_64_hex_chars'],
    ['ADMIN_TO_USER_CONTEXT_SECRET', 'replace_with_64_hex_chars'],
    ['BILLING_TO_USER_TOKEN', 'replace_with_64_hex_chars'],
    ['USER_TO_BILLING_TOKEN', 'replace_with_64_hex_chars'],
    ['ENCRYPTION_KEY', 'your-32-byte-hex-key-here'],
    ['API_KEY_HASH_SECRET', 'replace_with_64_hex_chars'],
    ['JWT_SECRET', 'test_jwt_secret_for_ci_only'],
  ])('flags %s when it still contains placeholder "%s"', (key, value) => {
    const env = { ...validProdEnv(), [key]: value } as NodeJS.ProcessEnv;
    const { errors } = checkProductionSecrets(env);
    expect(errors.some((e) => e.includes(key) && e.includes('placeholder'))).toBe(true);
  });

  it('flags missing required fields', () => {
    const env = { ...validProdEnv() };
    delete env.JWT_SECRET;
    const { errors } = checkProductionSecrets(env);
    expect(errors).toContain('JWT_SECRET is required but not set');
  });

  it('does not flag optional fields when absent', () => {
    const env = validProdEnv();
    const { errors } = checkProductionSecrets(env);
    expect(errors).toEqual([]);
  });

  it('flags optional fields when set with bad value', () => {
    const env = { ...validProdEnv(), SYNC_WEBHOOK_SECRET: 'changeme' };
    const { errors } = checkProductionSecrets(env);
    expect(errors.some((e) => e.includes('SYNC_WEBHOOK_SECRET'))).toBe(true);
  });

  it('requires ENCRYPTION_KEY to be exactly 64 hex chars', () => {
    const tooShort = { ...validProdEnv(), ENCRYPTION_KEY: '0'.repeat(32) };
    expect(checkProductionSecrets(tooShort).errors).toContain(
      'ENCRYPTION_KEY must be exactly 64 hex chars (32 bytes); got 32',
    );

    const notHex = { ...validProdEnv(), ENCRYPTION_KEY: 'z'.repeat(64) };
    expect(checkProductionSecrets(notHex).errors).toContain(
      'ENCRYPTION_KEY must be hex-encoded',
    );
  });

  it('requires API_KEY_HASH_SECRET to be exactly 64 hex chars', () => {
    const tooShort = { ...validProdEnv(), API_KEY_HASH_SECRET: '1'.repeat(32) };
    expect(checkProductionSecrets(tooShort).errors).toContain(
      'API_KEY_HASH_SECRET must be exactly 64 hex chars (32 bytes); got 32',
    );

    const notHex = { ...validProdEnv(), API_KEY_HASH_SECRET: 'z'.repeat(64) };
    expect(checkProductionSecrets(notHex).errors).toContain(
      'API_KEY_HASH_SECRET must be hex-encoded',
    );
  });

  it('enforces JWT_SECRET min length', () => {
    const env = { ...validProdEnv(), JWT_SECRET: 'short' };
    const { errors } = checkProductionSecrets(env);
    expect(errors.some((e) => e.includes('JWT_SECRET') && e.includes('below minimum'))).toBe(true);
  });

  it('ignores surrounding whitespace', () => {
    const env = { ...validProdEnv(), JWT_SECRET: `   ${'a'.repeat(64)}   ` };
    const { errors } = checkProductionSecrets(env);
    expect(errors).toEqual([]);
  });

  it('exposes the checks list so tests can iterate', () => {
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'JWT_SECRET' && c.required)).toBe(true);
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'API_KEY_HASH_SECRET' && c.required)).toBe(true);
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'ADMIN_TO_USER_TOKEN' && c.required)).toBe(true);
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'USER_TO_BILLING_TOKEN' && c.required)).toBe(true);
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'BILLING_INTERNAL_TOKEN')).toBe(false);
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'BILLING_DATABASE_URL')).toBe(false);
    expect(PRODUCTION_SECRETS.some((c) => c.name === 'STRIPE_SECRET_KEY')).toBe(false);
  });
});

describe('assertProductionSecrets', () => {
  it('returns silently when env is clean', () => {
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(validProdEnv(), logger, exit);
    expect(exit).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('calls exit(1) in production when placeholders found', () => {
    const env = { ...validProdEnv(), JWT_SECRET: 'replace_with_secret' };
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(env, logger, exit);
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalled();
    const msg = (logger.error.mock.calls[0] as [string])[0];
    expect(msg).toContain('JWT_SECRET');
  });

  it('treats APP_ENV=production as production', () => {
    const env = {
      ...validProdEnv(),
      NODE_ENV: 'development',
      APP_ENV: 'production',
      JWT_SECRET: 'replace_with_secret',
    };
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(env, logger, exit);
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('warns but does not exit in non-production', () => {
    const env = { ...validProdEnv(), NODE_ENV: 'development', JWT_SECRET: 'changeme' };
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(env, logger, exit);
    expect(exit).not.toHaveBeenCalled();
    expect(logger.log).toHaveBeenCalled();
    const msg = (logger.log.mock.calls[0] as [string])[0];
    expect(msg).toContain('WARNING');
    expect(msg).toContain('non-production');
  });

  it('warns in test env when fields missing', () => {
    const env = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(env, logger, exit);
    expect(exit).not.toHaveBeenCalled();
    expect(logger.log).toHaveBeenCalled();
  });

  it('aggregates all errors in the message, not just the first one', () => {
    const env = {
      NODE_ENV: 'production',
      JWT_SECRET: 'short',
      ENCRYPTION_KEY: 'nothex',
    } as NodeJS.ProcessEnv;
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(env, logger, exit);

    const msg = (logger.error.mock.calls[0] as [string])[0];
    expect(msg).toContain('JWT_SECRET');
    expect(msg).toContain('ENCRYPTION_KEY');
    expect(msg).toContain('SYNC_TOKEN'); // also required, missing
    expect(msg).toContain('DATABASE_URL');
    // SENTRY_DSN is currently optional — unset should NOT be flagged.
    expect(msg).not.toContain('SENTRY_DSN');
  });

  it('does not flag missing SENTRY_DSN (optional until observability vendor chosen)', () => {
    const env = validProdEnv();
    delete env.SENTRY_DSN;
    const logger = { log: jest.fn(), error: jest.fn() };
    const exit = jest.fn();
    assertProductionSecrets(env, logger, exit);
    expect(exit).not.toHaveBeenCalled();
  });
});
