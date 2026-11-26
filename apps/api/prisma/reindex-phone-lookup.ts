import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { CryptoService } from '../src/common/security/crypto.service';
import {
  AuditResult,
  SafeBackfillError,
  auditPhoneRows,
} from './backfill-phone-lookup';

const TRANSACTION_TIMEOUT_MS = 30 * 60 * 1000;
const NAMESPACE_FILE = '/var/run/secrets/kubernetes.io/serviceaccount/namespace';

type DryRunOptions = { mode: 'dry-run' };
type ApplyOptions = {
  mode: 'apply';
  expectedNamespace: string;
  expectedRewrites: number;
  expectedPlanHash: string;
};
type Options = DryRunOptions | ApplyOptions;

export interface ReindexPlan {
  inspected: number;
  alreadyCurrent: number;
  skippedUnsupported: number;
  rewrites: number;
  planHash: string;
}

function usage(): string {
  return [
    'Usage:',
    '  pnpm --filter @ruidong/api prisma:reindex-phone-lookup -- --dry-run',
    '  pnpm --filter @ruidong/api prisma:reindex-phone-lookup -- --apply \\',
    '    --expected-namespace=<namespace> --expected-rewrites=<count> \\',
    '    --expected-plan-hash=<64-hex>',
    '',
    'Apply is allowed only while ENTERPRISE_ADMIN_CREATION_ENABLED=false.',
    'It locks user writes, re-audits the complete table, verifies the pinned',
    'plan, and rewrites lookup keys atomically without logging phone values.',
  ].join('\n');
}

export function parseOptions(args: string[]): Options | 'help' {
  const normalizedArgs = args[0] === '--' ? args.slice(1) : args;
  if (normalizedArgs.length === 0 || (normalizedArgs.length === 1 && normalizedArgs[0] === '--dry-run')) {
    return { mode: 'dry-run' };
  }
  if (normalizedArgs.length === 1 && ['--help', '-h'].includes(normalizedArgs[0])) return 'help';
  if (!normalizedArgs.includes('--apply')) throw new SafeBackfillError('Unsupported arguments. Run with --help for usage.');
  const values = new Map(normalizedArgs.filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => { const at = arg.indexOf('='); return [arg.slice(2, at), arg.slice(at + 1)] as const; }));
  const expectedKeys = new Set(['expected-namespace', 'expected-rewrites', 'expected-plan-hash']);
  if (normalizedArgs.length !== 4 || normalizedArgs.filter((arg) => arg === '--apply').length !== 1
    || values.size !== expectedKeys.size || Array.from(values.keys()).some((key) => !expectedKeys.has(key))) {
    throw new SafeBackfillError('Unsupported arguments. Run with --help for usage.');
  }
  const expectedNamespace = values.get('expected-namespace')?.trim() ?? '';
  const expectedRewrites = Number(values.get('expected-rewrites'));
  const expectedPlanHash = values.get('expected-plan-hash')?.trim().toLowerCase() ?? '';
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(expectedNamespace)) throw new SafeBackfillError('A valid --expected-namespace is required.');
  if (!Number.isSafeInteger(expectedRewrites) || expectedRewrites < 1) throw new SafeBackfillError('--expected-rewrites must be a positive integer.');
  if (!/^[0-9a-f]{64}$/.test(expectedPlanHash)) throw new SafeBackfillError('--expected-plan-hash must be 64 lowercase hex characters.');
  return { mode: 'apply', expectedNamespace, expectedRewrites, expectedPlanHash };
}

export function buildPlan(audit: AuditResult): ReindexPlan {
  const digest = createHash('sha256');
  for (const row of audit.updates) {
    digest.update(JSON.stringify([
      row.id,
      createHash('sha256').update(row.storedPhone).digest('hex'),
      row.currentLookupKey,
      row.expectedLookupKey,
    ]));
    digest.update('\n');
  }
  return {
    inspected: audit.inspected,
    alreadyCurrent: audit.alreadyCurrent,
    skippedUnsupported: audit.skippedUnsupported,
    rewrites: audit.updates.length,
    planHash: digest.digest('hex'),
  };
}

function namespace(): string | null {
  try { return readFileSync(NAMESPACE_FILE, 'utf8').trim() || null; }
  catch { return null; }
}

function assertApplyEnvironment(options: ApplyOptions): void {
  if (process.env.ENTERPRISE_ADMIN_CREATION_ENABLED !== 'false') {
    throw new SafeBackfillError('Apply requires ENTERPRISE_ADMIN_CREATION_ENABLED=false.');
  }
  const actualNamespace = namespace();
  if (!actualNamespace || actualNamespace !== options.expectedNamespace) {
    throw new SafeBackfillError('Kubernetes namespace does not match --expected-namespace.');
  }
}

function assertExpectedPlan(actual: ReindexPlan, expected: ApplyOptions): void {
  if (actual.rewrites !== expected.expectedRewrites || actual.planHash !== expected.expectedPlanHash) {
    throw new SafeBackfillError('Reindex plan changed after dry-run; no rows were changed.');
  }
}

async function dryRun(prisma: PrismaClient, crypto: CryptoService): Promise<ReindexPlan> {
  const audit = await prisma.$transaction(
    (tx) => auditPhoneRows(tx, crypto, { allowMismatchedLookupKeys: true }),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: TRANSACTION_TIMEOUT_MS },
  );
  return buildPlan(audit);
}

async function apply(prisma: PrismaClient, crypto: CryptoService, options: ApplyOptions): Promise<ReindexPlan> {
  assertApplyEnvironment(options);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE');
    const audit = await auditPhoneRows(tx, crypto, { allowMismatchedLookupKeys: true });
    const plan = buildPlan(audit);
    assertExpectedPlan(plan, options);
    for (const row of audit.updates) {
      const changed = await tx.user.updateMany({
        where: { id: row.id, phone: row.storedPhone, phoneLookupKey: row.currentLookupKey },
        data: { phoneLookupKey: row.expectedLookupKey },
      });
      if (changed.count !== 1) throw new SafeBackfillError('Concurrent user change detected; no rows were changed.');
    }
    const verified = await auditPhoneRows(tx, crypto, { allowMismatchedLookupKeys: true });
    if (verified.updates.length !== 0) throw new SafeBackfillError('Post-write verification failed; no rows were changed.');
    return plan;
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    maxWait: TRANSACTION_TIMEOUT_MS,
    timeout: TRANSACTION_TIMEOUT_MS,
  });
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof SafeBackfillError) return error.message;
  if (error instanceof Prisma.PrismaClientKnownRequestError) return `Database operation failed (${error.code}); no phone values were logged.`;
  if (error instanceof Prisma.PrismaClientInitializationError) return 'Database connection failed; no phone values were logged.';
  return 'Unexpected reindex failure; no phone values were logged.';
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  if (options === 'help') { console.log(usage()); return; }
  const crypto = new CryptoService(new ConfigService());
  if (!crypto.phoneLookupEnabled) throw new SafeBackfillError('PHONE_LOOKUP_HMAC_KEY must be configured as a dedicated 64-hex secret.');
  const prisma = new PrismaClient();
  try {
    const plan = options.mode === 'apply' ? await apply(prisma, crypto, options) : await dryRun(prisma, crypto);
    console.log(`Phone lookup reindex ${options.mode} passed: inspected=${plan.inspected}, already_current=${plan.alreadyCurrent}, skipped_unsupported=${plan.skippedUnsupported}, rewrites=${plan.rewrites}, plan_hash=${plan.planHash}.`);
    console.log(options.mode === 'dry-run' ? 'No rows changed. Pin rewrites and plan_hash when applying.' : 'All pinned lookup-key rewrites were committed atomically.');
  } finally { await prisma.$disconnect(); }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(`Phone lookup reindex failed: ${safeFailureMessage(error)}`);
    process.exitCode = 1;
  });
}
