import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import {
  maskMainlandPhone,
  normalizeMainlandPhone,
} from '@ruidong/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from './crypto.service';

type UserLookupClient = Pick<Prisma.TransactionClient, 'user'>;

/**
 * Centralizes mainland-phone ownership lookup and persistence metadata.
 *
 * The database index stores only a keyed digest. During the expand/backfill
 * rollout we also read the finite set of historical formats that old API pods
 * could have persisted. Every candidate is verified against the decrypted raw
 * phone before it can identify an account.
 */
@Injectable()
export class PhoneLookupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  get enabled(): boolean {
    return this.crypto.phoneLookupEnabled;
  }

  keyFor(phone: unknown): string | null {
    const canonical = normalizeMainlandPhone(phone);
    if (!canonical || !this.crypto.phoneLookupEnabled) return null;
    return this.crypto.phoneLookupKey(canonical);
  }

  keyForStoredPhone(storedPhone: string | null | undefined): string | null {
    if (!storedPhone) return null;
    return this.keyFor(this.crypto.decrypt(storedPhone));
  }

  maskStoredPhone(storedPhone: string | null | undefined): string | null {
    if (!storedPhone) return null;
    return maskMainlandPhone(this.crypto.decrypt(storedPhone));
  }

  snapshot(phone: unknown): {
    lookupKey: string;
    masked: string;
    ciphertext: string;
  } {
    const canonical = normalizeMainlandPhone(phone);
    const masked = maskMainlandPhone(canonical);
    if (!canonical || !masked) {
      throw new ConflictException('手机号格式不正确');
    }
    return {
      lookupKey: this.requireKey(canonical),
      masked,
      ciphertext: this.crypto.encrypt(canonical),
    };
  }

  readSnapshot(storedPhone: string | null | undefined): string | null {
    if (!storedPhone) return null;
    return normalizeMainlandPhone(this.crypto.decrypt(storedPhone)) ?? null;
  }

  requireKey(phone: unknown): string {
    const canonical = normalizeMainlandPhone(phone);
    if (!canonical) {
      throw new ConflictException('手机号格式不正确');
    }
    if (!this.crypto.phoneLookupEnabled) {
      throw new ServiceUnavailableException('手机号功能尚未完成安全配置');
    }
    return this.crypto.phoneLookupKey(canonical);
  }

  writeData(phone: string | null): {
    phone: string | null;
    phoneLookupKey: string | null;
  } {
    const canonical = normalizeMainlandPhone(phone);
    return {
      phone: canonical ?? phone,
      phoneLookupKey: canonical && this.crypto.phoneLookupEnabled
        ? this.crypto.phoneLookupKey(canonical)
        : null,
    };
  }

  inviteData(phone: string): {
    phoneLookupKey: string;
    phoneMasked: string;
  } {
    const canonical = normalizeMainlandPhone(phone);
    const masked = maskMainlandPhone(canonical);
    if (!canonical || !masked) {
      throw new ConflictException('手机号格式不正确');
    }
    return {
      phoneLookupKey: this.requireKey(canonical),
      phoneMasked: masked,
    };
  }

  async findUser(
    phone: string,
    client: UserLookupClient = this.prisma,
  ): Promise<User | null> {
    const canonical = normalizeMainlandPhone(phone);
    if (!canonical) return null;

    const byId = new Map<string, User>();
    const lookupKey = this.keyFor(canonical);
    if (lookupKey) {
      const indexed = await this.findUserByKey(lookupKey, client);
      if (indexed && !this.matchesCanonical(indexed.phone, canonical)) {
        throw new InternalServerErrorException('手机号索引完整性校验失败');
      }
      if (indexed) byId.set(indexed.id, indexed);
    }

    // Transitional dual-read: old pods do not know phone_lookup_key. Include
    // both plaintext and deterministic legacy ciphertext representations, but
    // accept a row only after decrypting and normalizing its stored phone.
    const legacy = await client.user.findMany({
      where: {
        phone: { in: this.legacyStorageCandidates(canonical) },
      },
      take: 3,
    });
    for (const user of legacy) {
      if (this.matchesCanonical(user.phone, canonical)) {
        byId.set(user.id, user);
      }
    }

    if (byId.size > 1) {
      throw new ConflictException('该手机号关联多个历史账号，请联系管理员处理');
    }
    return byId.values().next().value ?? null;
  }

  async findUserByKey(
    lookupKey: string,
    client: UserLookupClient = this.prisma,
  ): Promise<User | null> {
    if (!/^[0-9a-f]{64}$/.test(lookupKey)) {
      throw new InternalServerErrorException('手机号索引格式非法');
    }
    const indexed = await client.user.findMany({
      where: { phoneLookupKey: lookupKey },
      take: 2,
    });
    if (indexed.length > 1) {
      throw new ConflictException('手机号索引关联多个账号，请联系管理员处理');
    }
    const user = indexed[0];
    if (!user) return null;
    const canonical = normalizeMainlandPhone(this.crypto.decrypt(user.phone));
    if (!canonical || this.keyFor(canonical) !== lookupKey) {
      throw new InternalServerErrorException('手机号索引完整性校验失败');
    }
    return user;
  }

  private matchesCanonical(storedPhone: string | null, canonical: string): boolean {
    if (!storedPhone) return false;
    return normalizeMainlandPhone(this.crypto.decrypt(storedPhone)) === canonical;
  }

  private legacyStorageCandidates(canonical: string): string[] {
    const head = canonical.slice(0, 3);
    const middle = canonical.slice(3, 7);
    const tail = canonical.slice(7);
    const plaintextCandidates = [
      canonical,
      `+86${canonical}`,
      `86${canonical}`,
      `${head}-${middle}-${tail}`,
      `${head} ${middle} ${tail}`,
      `+86 ${head}-${middle}-${tail}`,
      `+86 ${head} ${middle} ${tail}`,
      `86 ${head}-${middle}-${tail}`,
      `86 ${head} ${middle} ${tail}`,
    ];
    return [...new Set(
      plaintextCandidates.flatMap((candidate) => [
        candidate,
        this.crypto.encrypt(candidate),
      ]),
    )];
  }
}
