import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { isAbsolute, dirname, basename, join } from 'path';
import { randomUUID } from 'crypto';
import { writeFile, link, unlink } from 'fs/promises';
import { CryptoService } from '../src/common/security/crypto.service';
import { EnterpriseSubjectKeyService } from '../src/verification/enterprise-subject-key.service';
import { auditEnterpriseSubjects } from '../src/verification/enterprise-subject-audit';
import { BillingInternalClient } from '../src/billing/billing-internal.client';
import { BillingEnterpriseAccountClient } from '../src/billing/billing-provisioning.client';

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--output' || !isAbsolute(args[1])) {
    throw new Error('Usage: audit-enterprise-subjects.ts --output ABSOLUTE_NEW_FILE; no apply mode');
  }
  // Never silently inherit DATABASE_URL or load a deployment .env.
  const url = process.env.USER_DB_AUDIT_URL;
  if (!url || !/^postgres(?:ql)?:$/.test(new URL(url).protocol)) throw new Error('Explicit USER_DB_AUDIT_URL required');
  if (!process.env.BILLING_SERVICE_URL || !process.env.USER_TO_BILLING_TOKEN) throw new Error('Explicit Billing endpoint and caller credentials required');
  const config = new ConfigService(process.env);
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const temporary = join(dirname(args[1]), `.${basename(args[1])}.${randomUUID()}.tmp`);
  try {
    const report = await auditEnterpriseSubjects(prisma, new EnterpriseSubjectKeyService(config), new CryptoService(config),
      new BillingEnterpriseAccountClient(new BillingInternalClient(config)));
    await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    // Same-directory hard link publishes atomically and refuses overwriting an existing report.
    await link(temporary, args[1]);
    console.log(JSON.stringify({ output: args[1], complete: report.complete, reportSha256: report.reportSha256, counts: report.counts }));
    if (!report.complete) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
    await unlink(temporary).catch(() => undefined);
  }
}
main().catch(() => {
  // Do not print connection strings, tokens, decrypted PII or raw dependency errors.
  console.error('Enterprise subject audit failed; check explicit configuration, database access and record limit. No data was written.');
  process.exitCode = 1;
});
