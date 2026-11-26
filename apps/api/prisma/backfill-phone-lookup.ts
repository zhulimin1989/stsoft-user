import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { normalizeMainlandPhone } from '@ruidong/shared';
import { CryptoService } from '../src/common/security/crypto.service';

const PAGE_SIZE = 500;
const TRANSACTION_TIMEOUT_MS = 30 * 60 * 1000;

export type BackfillClient = Pick<Prisma.TransactionClient, 'user'>;

export interface AuditedPhoneRow {
  id: string;
  storedPhone: string;
  currentLookupKey: string | null;
  expectedLookupKey: string;
}

export interface AuditResult {
  inspected: number;
  alreadyCurrent: number;
  skippedUnsupported: number;
  updates: AuditedPhoneRow[];
}

export interface AuditPhoneRowsOptions {
  /**
   * A normal backfill must fail closed when a populated blind index differs.
   * Controlled environment re-indexing opts in explicitly after a dry-run has
   * pinned the exact plan hash and rewrite count.
   */
  allowMismatchedLookupKeys?: boolean;
}

export class SafeBackfillError extends Error {}

function looksLikeEncryptedStorage(value: string): boolean {
  const trimmed = value.trim();
  if (
    trimmed.length < 24
    || trimmed.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)
  ) {
    return false;
  }

  try {
    const decoded = Buffer.from(trimmed, 'base64');
    return decoded.length >= 17 && decoded.toString('base64') === trimmed;
  } catch {
    return false;
  }
}

function isDeletedPhoneTombstone(
  plaintext: string,
  deletedAt: Date | null,
): boolean {
  return deletedAt !== null && plaintext.startsWith('deleted:');
}

function isClearlyNonMainlandPlaintext(plaintext: string): boolean {
  const compact = plaintext.trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{6,14}$/.test(compact) && !compact.startsWith('+86');
}

function usage(): string {
  return [
    'Usage: pnpm --filter @ruidong/api prisma:backfill-phone-lookup [--dry-run|--apply]',
    '',
    'The default mode is --dry-run. --apply re-runs the full audit while holding',
    'a users-table write lock, then conditionally writes every missing lookup key.',
  ].join('\n');
}

function parseMode(args: string[]): 'help' | 'dry-run' | 'apply' {
  if (args.length === 0) return 'dry-run';
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) return 'help';
  if (args.length === 1 && args[0] === '--dry-run') return 'dry-run';
  if (args.length === 1 && args[0] === '--apply') return 'apply';
  throw new SafeBackfillError('Unsupported arguments. Run with --help for usage.');
}

export async function auditPhoneRows(
  client: BackfillClient,
  crypto: CryptoService,
  options: AuditPhoneRowsOptions = {},
): Promise<AuditResult> {
  const updates: AuditedPhoneRow[] = [];
  const ownerByLookupKey = new Map<string, string>();
  let alreadyCurrent = 0;
  let skippedUnsupported = 0;
  let inspected = 0;
  let cursor: string | undefined;

  for (;;) {
    const rows = await client.user.findMany({
      where: {
        OR: [
          { phone: { not: null } },
          { phoneLookupKey: { not: null } },
        ],
      },
      select: {
        id: true,
        phone: true,
        phoneLookupKey: true,
        deletedAt: true,
      },
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    if (rows.length === 0) break;

    for (const row of rows) {
      inspected += 1;
      if (row.phone === null) {
        throw new SafeBackfillError(
          `Integrity audit failed: user ${row.id} has a lookup key without a phone.`,
        );
      }

      const plaintext = crypto.decrypt(row.phone);
      const canonical = normalizeMainlandPhone(plaintext);
      if (!canonical) {
        if (row.phoneLookupKey !== null) {
          throw new SafeBackfillError(
            `Integrity audit failed: user ${row.id} has a lookup key for an unsupported phone value.`,
          );
        }
        if (
          !plaintext
          || (plaintext === row.phone && looksLikeEncryptedStorage(row.phone))
        ) {
          throw new SafeBackfillError(
            `Integrity audit failed: user ${row.id} contains suspected encrypted phone data that could not be decrypted.`,
          );
        }
        if (
          isDeletedPhoneTombstone(plaintext, row.deletedAt)
          || isClearlyNonMainlandPlaintext(plaintext)
        ) {
          skippedUnsupported += 1;
          continue;
        }
        throw new SafeBackfillError(
          `Integrity audit failed: user ${row.id} has an unreadable or unsupported phone value.`,
        );
      }

      const expectedLookupKey = crypto.phoneLookupKey(canonical);
      if (
        row.phoneLookupKey !== null
        && row.phoneLookupKey !== expectedLookupKey
        && !options.allowMismatchedLookupKeys
      ) {
        throw new SafeBackfillError(
          `Integrity audit failed: user ${row.id} has a mismatched phone lookup key.`,
        );
      }

      const existingOwner = ownerByLookupKey.get(expectedLookupKey);
      if (existingOwner && existingOwner !== row.id) {
        throw new SafeBackfillError(
          `Phone ownership conflict detected between users ${existingOwner} and ${row.id}.`,
        );
      }
      ownerByLookupKey.set(expectedLookupKey, row.id);

      if (row.phoneLookupKey === expectedLookupKey) {
        alreadyCurrent += 1;
      } else {
        updates.push({
          id: row.id,
          storedPhone: row.phone,
          currentLookupKey: row.phoneLookupKey,
          expectedLookupKey,
        });
      }
    }

    cursor = rows.at(-1)!.id;
  }

  return { inspected, alreadyCurrent, skippedUnsupported, updates };
}

async function runDryRun(
  prisma: PrismaClient,
  crypto: CryptoService,
): Promise<AuditResult> {
  return prisma.$transaction(
    (transaction) => auditPhoneRows(transaction, crypto),
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: TRANSACTION_TIMEOUT_MS,
    },
  );
}

async function runApply(
  prisma: PrismaClient,
  crypto: CryptoService,
): Promise<AuditResult> {
  return prisma.$transaction(
    async (transaction) => {
      // Reads remain available. Inserts/updates/deletes wait until the complete
      // audit and apply transaction commits, closing the old-pod race window.
      await transaction.$executeRawUnsafe(
        'LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE',
      );

      const audit = await auditPhoneRows(transaction, crypto);
      for (const row of audit.updates) {
        const result = await transaction.user.updateMany({
          where: {
            id: row.id,
            phone: row.storedPhone,
            phoneLookupKey: row.currentLookupKey,
          },
          data: { phoneLookupKey: row.expectedLookupKey },
        });
        if (result.count !== 1) {
          throw new SafeBackfillError(
            `Concurrent modification detected for user ${row.id}; no changes were committed.`,
          );
        }
      }
      return audit;
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: TRANSACTION_TIMEOUT_MS,
      timeout: TRANSACTION_TIMEOUT_MS,
    },
  );
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof SafeBackfillError) return error.message;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return `Database operation failed (${error.code}); no phone values were logged.`;
  }
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return 'Database connection failed; no phone values were logged.';
  }
  return 'Unexpected backfill failure; no phone values were logged.';
}

async function main(): Promise<void> {
  const mode = parseMode(process.argv.slice(2));
  if (mode === 'help') {
    console.log(usage());
    return;
  }

  const crypto = new CryptoService(new ConfigService());
  if (!crypto.phoneLookupEnabled) {
    throw new SafeBackfillError(
      'PHONE_LOOKUP_HMAC_KEY must be configured as a dedicated 64-hex secret.',
    );
  }

  const prisma = new PrismaClient();
  try {
    const result = mode === 'apply'
      ? await runApply(prisma, crypto)
      : await runDryRun(prisma, crypto);

    console.log(
      `Phone lookup ${mode} passed: inspected=${result.inspected}, `
      + `already_current=${result.alreadyCurrent}, `
      + `skipped_unsupported=${result.skippedUnsupported}, `
      + `pending_updates=${result.updates.length}.`,
    );
    if (mode === 'dry-run' && result.updates.length > 0) {
      console.log('No rows changed. Re-run with --apply to write the audited keys.');
    } else if (mode === 'apply') {
      console.log('All audited lookup keys were committed atomically.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(`Phone lookup backfill failed: ${safeFailureMessage(error)}`);
    process.exitCode = 1;
  });
}
