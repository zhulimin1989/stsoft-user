import {
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { CryptoService } from './crypto.service';
import { PhoneLookupService } from './phone-lookup.service';

const LOOKUP_KEY = '23'.repeat(32);
const ENCRYPTION_KEY = '45'.repeat(32);

function buildService() {
  const config = {
    get: jest.fn((key: string) => ({
      PHONE_LOOKUP_HMAC_KEY: LOOKUP_KEY,
      EMAIL_PHONE_ENCRYPTION_KEY: ENCRYPTION_KEY,
    })[key]),
  };
  const crypto = new CryptoService(config as any);
  const prisma = {
    user: { findMany: jest.fn() },
  };
  return {
    crypto,
    prisma,
    service: new PhoneLookupService(prisma as any, crypto),
  };
}

function user(id: string, phone: string, phoneLookupKey: string | null = null) {
  return {
    id,
    email: null,
    phone,
    phoneLookupKey,
    password: '',
    nickname: '',
    avatar: null,
    role: 'USER',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    externalId: null,
    lastLoginAt: null,
    currentTenantId: null,
  };
}

describe('PhoneLookupService', () => {
  it('stores a keyed digest and finds an indexed encrypted legacy phone', async () => {
    const { service, prisma, crypto } = buildService();
    const key = service.keyFor('13800138000')!;
    const indexed = user('user-1', crypto.encrypt('+86 138-0013-8000'), key);
    prisma.user.findMany
      .mockResolvedValueOnce([indexed])
      .mockResolvedValueOnce([indexed]);

    await expect(service.findUser('13800138000')).resolves.toEqual(indexed);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('13800138000');
    expect(prisma.user.findMany).toHaveBeenNthCalledWith(1, {
      where: { phoneLookupKey: key },
      take: 2,
    });
  });

  it('fails closed when an indexed row no longer matches its raw phone', async () => {
    const { service, prisma } = buildService();
    const requestedKey = service.keyFor('13800138000')!;
    prisma.user.findMany.mockResolvedValueOnce([
      user('stale-user', '13900139000', requestedKey),
    ]);

    await expect(service.findUser('13800138000')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
  });

  it('supports rollout reads for common plaintext +86 formats', async () => {
    const { service, prisma } = buildService();
    const legacy = user('legacy-user', '+86 138-0013-8000');
    prisma.user.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([legacy]);

    await expect(service.findUser('13800138000')).resolves.toEqual(legacy);
    const legacyWhere = prisma.user.findMany.mock.calls[1][0].where.phone.in;
    expect(legacyWhere).toContain('+86 138-0013-8000');
  });

  it('rejects two historical formats resolving to different accounts', async () => {
    const { service, prisma } = buildService();
    prisma.user.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        user('user-1', '13800138000'),
        user('user-2', '+8613800138000'),
      ]);

    await expect(service.findUser('13800138000')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('normalizes new mainland writes and leaves unsupported phones unindexed', () => {
    const { service } = buildService();

    expect(service.writeData('+86 138-0013-8000')).toEqual({
      phone: '13800138000',
      phoneLookupKey: service.keyFor('13800138000'),
    });
    expect(service.writeData('+15550000000')).toEqual({
      phone: '+15550000000',
      phoneLookupKey: null,
    });
  });

  it('masks an encrypted historical phone before directory serialization', () => {
    const { service, crypto } = buildService();

    expect(service.maskStoredPhone(crypto.encrypt('+86 138-0013-8000')))
      .toBe('138****8000');
  });

  it('encrypts and restores an accepted phone snapshot without weakening its lookup key', () => {
    const { service } = buildService();
    const snapshot = service.snapshot('+86 138-0013-8000');

    expect(snapshot).toMatchObject({
      lookupKey: service.keyFor('13800138000'),
      masked: '138****8000',
    });
    expect(snapshot.ciphertext).not.toContain('13800138000');
    expect(service.readSnapshot(snapshot.ciphertext)).toBe('13800138000');
  });
});
