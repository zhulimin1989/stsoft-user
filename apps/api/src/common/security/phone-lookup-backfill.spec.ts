import { ConfigService } from '@nestjs/config';
import {
  auditPhoneRows,
  BackfillClient,
} from '../../../prisma/backfill-phone-lookup';
import { CryptoService } from './crypto.service';

interface AuditRow {
  id: string;
  phone: string | null;
  phoneLookupKey: string | null;
  deletedAt: Date | null;
}

function createCrypto(values: Record<string, string | undefined>): CryptoService {
  return new CryptoService({
    get: <T = string>(name: string): T | undefined => values[name] as T | undefined,
  } as ConfigService);
}

function createClient(rows: AuditRow[]): BackfillClient {
  const findMany = jest.fn()
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce([]);
  return { user: { findMany } } as unknown as BackfillClient;
}

describe('phone lookup backfill audit', () => {
  const lookupKey = '77'.repeat(32);

  it('skips an explicit soft-delete tombstone without creating a lookup key', async () => {
    const result = await auditPhoneRows(
      createClient([{
        id: 'deleted-user',
        phone: 'deleted:deleted-user',
        phoneLookupKey: null,
        deletedAt: new Date('2026-08-07T00:00:00.000Z'),
      }]),
      createCrypto({ PHONE_LOOKUP_HMAC_KEY: lookupKey }),
    );

    expect(result).toMatchObject({
      inspected: 1,
      skippedUnsupported: 1,
      alreadyCurrent: 0,
      updates: [],
    });
  });

  it('skips an encrypted soft-delete tombstone only after successful decryption', async () => {
    const encryptionKey = '66'.repeat(32);
    const crypto = createCrypto({
      EMAIL_PHONE_ENCRYPTION_KEY: encryptionKey,
      PHONE_LOOKUP_HMAC_KEY: lookupKey,
    });
    const result = await auditPhoneRows(
      createClient([{
        id: 'encrypted-deleted-user',
        phone: crypto.encrypt('deleted:encrypted-deleted-user'),
        phoneLookupKey: null,
        deletedAt: new Date('2026-08-07T00:00:00.000Z'),
      }]),
      crypto,
    );

    expect(result.skippedUnsupported).toBe(1);
    expect(result.updates).toHaveLength(0);
  });

  it('skips clearly non-mainland plaintext when no lookup key exists', async () => {
    const result = await auditPhoneRows(
      createClient([{
        id: 'overseas-user',
        phone: '+1 (415) 555-2671',
        phoneLookupKey: null,
        deletedAt: null,
      }]),
      createCrypto({ PHONE_LOOKUP_HMAC_KEY: lookupKey }),
    );

    expect(result.skippedUnsupported).toBe(1);
    expect(result.updates).toHaveLength(0);
  });

  it('fails closed when an unsupported value already has a lookup key', async () => {
    await expect(auditPhoneRows(
      createClient([{
        id: 'corrupt-index-user',
        phone: '+1 (415) 555-2671',
        phoneLookupKey: '88'.repeat(32),
        deletedAt: null,
      }]),
      createCrypto({ PHONE_LOOKUP_HMAC_KEY: lookupKey }),
    )).rejects.toThrow('has a lookup key for an unsupported phone value');
  });

  it('fails closed when a wrong encryption key leaves suspected ciphertext unreadable', async () => {
    const writer = createCrypto({
      EMAIL_PHONE_ENCRYPTION_KEY: '99'.repeat(32),
    });
    const ciphertext = writer.encrypt('13800138000');
    const reader = createCrypto({
      EMAIL_PHONE_ENCRYPTION_KEY: 'aa'.repeat(32),
      PHONE_LOOKUP_HMAC_KEY: lookupKey,
    });

    await expect(auditPhoneRows(
      createClient([{
        id: 'encrypted-user',
        phone: ciphertext,
        phoneLookupKey: null,
        deletedAt: null,
      }]),
      reader,
    )).rejects.toThrow('suspected encrypted phone data that could not be decrypted');
  });

  it('does not misclassify base64-shaped ciphertext as unsupported plaintext', async () => {
    const writer = createCrypto({
      EMAIL_PHONE_ENCRYPTION_KEY: 'bb'.repeat(32),
    });
    const ciphertext = writer.encrypt('13900139000');

    await expect(auditPhoneRows(
      createClient([{
        id: 'missing-decryption-key-user',
        phone: ciphertext,
        phoneLookupKey: null,
        deletedAt: null,
      }]),
      createCrypto({ PHONE_LOOKUP_HMAC_KEY: lookupKey }),
    )).rejects.toThrow('suspected encrypted phone data that could not be decrypted');
  });
});
