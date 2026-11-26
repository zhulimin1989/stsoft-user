import { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import { CryptoService } from '../common/security/crypto.service';
import { EnterpriseSubjectKeyService } from './enterprise-subject-key.service';
import { BillingEnterpriseAccountClient } from '../billing/billing-provisioning.client';
import { z } from 'zod';

const reconcileFacts = z.object({
  tombstoned: z.boolean(), accountCount: z.number().int().nonnegative(),
  accounts: z.array(z.object({
    accountId: z.string().min(1), status: z.string().min(1),
    deletedAt: z.string().datetime().nullable(), quarantinedAt: z.string().datetime().nullable(),
    tenantBindingCleared: z.boolean(), activeMemberCount: z.number().int().nonnegative(),
    balanceUsd: z.string().nullable(),
  })),
});

/** No write API. Snapshot is User-owned; Billing facts are obtained only over HTTP. */
export async function auditEnterpriseSubjects(
  prisma: PrismaClient,
  keys: EnterpriseSubjectKeyService,
  crypto: CryptoService,
  billing: Pick<BillingEnterpriseAccountClient, 'checkEnterpriseSubject' | 'reconcileEnterpriseProvisioning'>,
  maxRecords = 20_000,
) {
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 100_000) throw new Error('Invalid audit record limit');
  // Fail before reading data if the dedicated key is absent/invalid/reused.
  const keyIdentity = keys.key('000000000000000000');
  const startedAt = new Date().toISOString();
  const snapshot = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '30s'`;
    const identity = await tx.$queryRaw<Array<{ database: string; snapshot: string }>>`
      SELECT current_database() AS database, txid_current_snapshot()::text AS snapshot
    `;
    const verifications: Array<{
      id: string; userId: string; status: string; uscc: string | null; releasedAt: Date | null; releaseReason: string | null;
    }> = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await tx.userVerification.findMany({
        where: { type: 'ENTERPRISE', ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: 'asc' }, take: Math.min(200, maxRecords + 1 - verifications.length),
        select: { id: true, userId: true, status: true, uscc: true, releasedAt: true, releaseReason: true },
      });
      verifications.push(...page);
      if (verifications.length > maxRecords) throw new Error('Audit record limit exceeded; no complete report');
      if (!page.length) break;
      cursor = page[page.length - 1].id;
    }
    const applications = await tx.enterpriseOnboardingApplication.findMany({
      orderBy: { id: 'asc' }, take: maxRecords + 1,
      select: { id: true, verificationId: true, userId: true, reviewStatus: true, creationSource: true },
    });
    const provisionings = await tx.enterpriseAccountProvisioning.findMany({
      orderBy: { id: 'asc' }, take: maxRecords + 1,
      select: { id: true, verificationId: true, userId: true, status: true, billingAccountId: true, tenantId: true },
    });
    const claims = await tx.enterpriseSubjectClaim.findMany({
      orderBy: { usccKey: 'asc' }, take: maxRecords + 1,
      select: { usccKey: true, verificationId: true, userId: true, releasedAt: true },
    });
    if ([applications, provisionings, claims].some((rows) => rows.length > maxRecords)) throw new Error('Audit record limit exceeded; no complete report');
    return { identity: identity[0], verifications, applications, provisionings, claims };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000 });

  const byVerification = new Map(snapshot.verifications.map((v) => [v.id, v]));
  const apps = new Map(snapshot.applications.map((a) => [a.verificationId, a]));
  const provs = new Map(snapshot.provisionings.map((p) => [p.verificationId, p]));
  const claims = new Map(snapshot.claims.map((c) => [c.usccKey, c]));
  type Verification = typeof snapshot.verifications[number];
  const groups = new Map<string, { canonical: string; rows: Verification[]; variants: string[] }>();
  const findings: Array<{ kind: string; verificationId?: string; recordId?: string; usccKey?: string }> = [];
  for (const v of snapshot.verifications) {
    const decrypted = crypto.decrypt(v.uscc);
    const canonical = keys.normalize(decrypted);
    if (!canonical) {
      findings.push({ kind: v.uscc == null ? 'MISSING_USCC' : 'INVALID_OR_UNREADABLE_USCC', verificationId: v.id });
      continue;
    }
    const key = keys.key(canonical);
    const group = groups.get(key) ?? { canonical, rows: [], variants: [] };
    group.rows.push(v);
    if (decrypted !== canonical) group.variants.push(v.id);
    groups.set(key, group);
  }
  for (const row of [...snapshot.applications, ...snapshot.provisionings]) {
    if (!byVerification.has(row.verificationId)) findings.push({ kind: 'ORPHAN_OR_NON_ENTERPRISE_REFERENCE', recordId: row.id, verificationId: row.verificationId });
  }
  for (const claim of snapshot.claims) {
    if (!groups.get(claim.usccKey)?.rows.some((v) => v.id === claim.verificationId && v.userId === claim.userId)) {
      findings.push({ kind: 'CLAIM_POINTER_MISMATCH', usccKey: claim.usccKey, verificationId: claim.verificationId });
    }
  }
  let complete = true;
  const subjects = [];
  for (const [usccKey, group] of groups) {
    const reasons = new Set<string>();
    const live = group.rows.filter((v) => !v.releasedAt);
    if (live.length > 1) reasons.add('DUPLICATE_LIVE_VERIFICATIONS');
    if (live.length === 0) reasons.add('RELEASED_HISTORY_ONLY');
    if (group.rows.some((v) => v.releasedAt)) reasons.add('RELEASED_HISTORY_REQUIRES_EVIDENCE');
    const claim = claims.get(usccKey);
    if (claim?.releasedAt) reasons.add('RELEASED_CLAIM_REQUIRES_EVIDENCE');
    if (claim && !group.rows.some((v) => v.id === claim.verificationId && v.userId === claim.userId)) reasons.add('CLAIM_POINTER_MISMATCH');
    if (claim && !claim.releasedAt && !live.some((v) => v.id === claim.verificationId && v.userId === claim.userId)) reasons.add('CLAIM_NOT_ON_LIVE_VERIFICATION');
    let accountIds: string[] = [];
    let billingObservedAt: string | null = null;
    try {
      const check = await billing.checkEnterpriseSubject(group.canonical);
      accountIds = check.accounts.map((a) => a.accountId);
      if (check.truncated) { reasons.add('BILLING_RESULT_TRUNCATED'); complete = false; }
      if (check.accounts.length > 1) reasons.add('MULTIPLE_BILLING_ACCOUNTS');
      for (const account of check.accounts) {
        if (account.type !== 'enterprise' || account.status !== 'active' || account.deletedAt || account.quarantinedAt) reasons.add('BILLING_HISTORY_OR_BLOCKED');
        if (!live.some((v) => v.id === account.verificationId && v.userId === account.ownerUserId)) reasons.add('BILLING_OWNER_OR_VERIFICATION_MISMATCH');
      }
      for (const v of group.rows) {
        const parsed = reconcileFacts.safeParse(await billing.reconcileEnterpriseProvisioning(v.id));
        // Older or malformed responses must never look like an empty, free subject.
        if (!parsed.success || parsed.data.accountCount !== parsed.data.accounts.length
          || new Set(parsed.data.accounts.map((a) => a.accountId)).size !== parsed.data.accounts.length) {
          throw new Error('Invalid reconcile response');
        }
        const facts = parsed.data;
        if (facts.tombstoned) reasons.add('BILLING_TOMBSTONE');
        if (facts.accounts.some((a) => !accountIds.includes(a.accountId))) reasons.add('BILLING_USCC_OR_SNAPSHOT_MISMATCH');
        if (facts.accounts.some((a) => a.status !== 'active' || a.deletedAt || a.quarantinedAt)) reasons.add('BILLING_HISTORY_OR_BLOCKED');
        if (facts.accounts.some((a) => a.balanceUsd == null || a.activeMemberCount === 0 || a.tenantBindingCleared)) reasons.add('BILLING_PARTIAL_RESOURCES');
        const app = apps.get(v.id);
        const prov = provs.get(v.id);
        if ((app && app.userId !== v.userId) || (prov && prov.userId !== v.userId)) reasons.add('USER_REFERENCE_OWNER_MISMATCH');
        if (v.status === 'REJECTED' || app?.reviewStatus === 'REJECTED') reasons.add('REJECTED_REQUIRES_EVIDENCE');
        if (prov && !['PENDING', 'VERIFYING', 'PROVISIONING', 'ACTIVE'].includes(prov.status)) reasons.add('FAILED_OR_VOID_PROVISIONING');
        if (prov?.status === 'ACTIVE' && (!prov.tenantId || !prov.billingAccountId || !facts.accounts.some((a) => a.accountId === prov.billingAccountId))) reasons.add('ACTIVE_RESOURCES_INCOMPLETE');
      }
      billingObservedAt = new Date().toISOString();
    } catch {
      reasons.add('BILLING_DEPENDENCY_UNAVAILABLE'); complete = false;
    }
    subjects.push({
      usccKey, classification: reasons.size ? 'MANUAL_REVIEW' : (claim ? 'ALREADY_CLAIMED' : 'CANDIDATE_CLAIM'),
      reasons: [...reasons].sort(), normalizedVariantVerificationIds: group.variants,
      candidate: reasons.size || live.length !== 1 ? null : { verificationId: live[0].id, userId: live[0].userId },
      claim: claim ? { ...claim, releasedAt: claim.releasedAt?.toISOString() ?? null } : null,
      verifications: group.rows.map((v) => ({
        verificationId: v.id, userId: v.userId, status: v.status, released: Boolean(v.releasedAt),
        application: apps.get(v.id) ?? null, provisioning: provs.get(v.id) ?? null,
      })), accountIds, billingObservedAt,
    });
  }
  const report = {
    formatVersion: 1, mode: 'READ_ONLY_DRY_RUN', scope: 'USER_ENTERPRISE_VERIFICATIONS_AND_REFERENCES',
    startedAt, completedAt: new Date().toISOString(), complete, automaticBackfillAllowed: false,
    keyIdentity, snapshot: snapshot.identity, maxRecords,
    coverageLimitations: ['Billing-only orphans and USCC-less tombstones require a separate Billing-authoritative inventory', 'User snapshot and subsequent Billing reads are not a cross-service transaction'],
    counts: { verifications: snapshot.verifications.length, applications: snapshot.applications.length, provisionings: snapshot.provisionings.length, claims: snapshot.claims.length },
    findings, subjects,
  };
  return { ...report, reportSha256: createHash('sha256').update(JSON.stringify(report)).digest('hex') };
}
