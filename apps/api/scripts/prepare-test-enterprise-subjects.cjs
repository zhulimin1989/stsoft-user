// Explicit non-production preparation. Reserves existing codes; never repairs accounts or changes ownership.
require('reflect-metadata');
const fs = require('node:fs');
const { ConfigService } = require('@nestjs/config');
const { PrismaClient } = require('@prisma/client');
const { auditEnterpriseSubjects } = require('../dist/verification/enterprise-subject-audit');
const { CryptoService } = require('../dist/common/security/crypto.service');
const { EnterpriseSubjectKeyService } = require('../dist/verification/enterprise-subject-key.service');
const { BillingInternalClient } = require('../dist/billing/billing-internal.client');
const { BillingEnterpriseAccountClient } = require('../dist/billing/billing-provisioning.client');
const { buildEnterpriseSubjectResolutionPlan } = require('./enterprise-subject-resolution-policy.cjs');

const targets = {
  test: {
    namespace: 'raytone-nprod', database: 'ruidong_console_v2', operatorPrefix: 'test-enablement',
    purpose: 'TEST_ENABLEMENT', holdAction: 'ENTERPRISE_TEST_LEGACY_CODE_HELD',
    backfillAction: 'ENTERPRISE_TEST_SUBJECT_BACKFILLED',
  },
  'uat-aliyun-shanghai': {
    namespace: 'raytone-uat-aliyun-shanghai', database: 'ruidong_console', operatorPrefix: 'uat-enablement',
    purpose: 'UAT_ENABLEMENT', holdAction: 'ENTERPRISE_UAT_LEGACY_CODE_HELD',
    backfillAction: 'ENTERPRISE_UAT_SUBJECT_BACKFILLED',
  },
};

async function loadResolutionEvidence(db, subjects) {
  const verificationIds = subjects.flatMap(subject => subject.verifications.map(row => row.verificationId));
  const userIds = [...new Set(subjects.flatMap(subject => subject.verifications.map(row => row.userId)))];
  const [verifications, users, applications, provisionings, identityStates] = await Promise.all([
    db.userVerification.findMany({ where: { id: { in: verificationIds } }, select: {
      id: true, userId: true, releasedAt: true, releaseReason: true, releaseSlot: true,
    } }),
    db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, isActive: true, deletedAt: true } }),
    db.enterpriseOnboardingApplication.findMany({ where: { verificationId: { in: verificationIds } }, select: {
      verificationId: true, reviewStatus: true, createdAt: true,
    } }),
    db.enterpriseAccountProvisioning.findMany({ where: { verificationId: { in: verificationIds } }, select: {
      verificationId: true, status: true,
    } }),
    db.userIdentityState.findMany({ where: { userId: { in: userIds } }, select: {
      userId: true, currentVerificationId: true,
    } }),
  ]);
  const by = (rows, key) => new Map(rows.map(row => [row[key], row]));
  const verificationById = by(verifications, 'id'), userById = by(users, 'id');
  const applicationByVerification = by(applications, 'verificationId');
  const provisioningByVerification = by(provisionings, 'verificationId');
  const identityByUser = by(identityStates, 'userId');
  return new Map(verificationIds.map(verificationId => {
    const verification = verificationById.get(verificationId);
    const user = verification && userById.get(verification.userId);
    const application = applicationByVerification.get(verificationId);
    const provisioning = provisioningByVerification.get(verificationId);
    return [verificationId, verification && user && application ? {
      verificationId, userId: verification.userId, userActive: user.isActive, userDeletedAt: user.deletedAt,
      released: Boolean(verification.releasedAt), releaseReason: verification.releaseReason,
      releaseSlot: verification.releaseSlot, applicationStatus: application.reviewStatus,
      applicationCreatedAt: application.createdAt.toISOString(), provisioningStatus: provisioning?.status ?? null,
      currentIdentityVerificationId: identityByUser.get(verification.userId)?.currentVerificationId ?? null,
    } : null];
  }).filter(([, value]) => value));
}

function evidenceSnapshot(evidence, verificationIds) {
  return verificationIds.slice().sort().map(id => evidence.get(id));
}

async function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  input.usccHmacKey ||= process.env.ENTERPRISE_USCC_HMAC_KEY;
  const target = targets[input.environment];
  if (!target || input.namespace !== target.namespace || !['plan', 'validate', 'reserve'].includes(input.mode)) {
    throw new Error('Explicit supported environment/namespace and preparation mode required');
  }
  if (process.env.POD_NAMESPACE && process.env.POD_NAMESPACE !== target.namespace) {
    throw new Error('Runtime namespace does not match preparation target');
  }
  if (!/^[0-9a-f]{64}$/i.test(input.usccHmacKey || '') || !/^[0-9a-f-]{36}$/i.test(input.operationId || '')) {
    throw new Error('Dedicated key and operation UUID required');
  }
  const resolutions = input.resolutions ?? [];
  if (!Array.isArray(resolutions) || (resolutions.length && input.environment !== 'uat-aliyun-shanghai')) {
    throw new Error('Explicit duplicate resolutions are supported only for Shanghai UAT');
  }
  const config = new ConfigService({ ...process.env, ENTERPRISE_USCC_HMAC_KEY: input.usccHmacKey });
  const prisma = new PrismaClient();
  const keys = new EnterpriseSubjectKeyService(config), crypto = new CryptoService(config);
  const billing = new BillingEnterpriseAccountClient(new BillingInternalClient(config));
  try {
    const [database] = await prisma.$queryRawUnsafe('SELECT current_database() AS name');
    if (database.name !== target.database) throw new Error('Unexpected preparation database');
    const report = await auditEnterpriseSubjects(prisma, keys, crypto, billing);
    if (!report.complete || report.findings.length) throw new Error('Incomplete or structurally inconsistent history');
    const initialEvidence = await loadResolutionEvidence(prisma, report.subjects);
    const { reservations, duplicateGroups } = buildEnterpriseSubjectResolutionPlan(report.subjects, resolutions, initialEvidence);
    const governedVerificationIds = duplicateGroups.flatMap(group => [group.winner.verificationId, ...group.losers.map(row => row.verificationId)]);
    const summary = { mode: input.mode, records: report.counts.verifications, codes: reservations.length,
      conservativeHolds: reservations.filter(row => row.manual).length, findings: report.findings.length,
      reasons: [...new Set(reservations.flatMap(row => row.reasons))].sort(), duplicateSubjects: duplicateGroups.length,
      duplicatesReleased: 0, duplicateReleasesReused: 0, inserted: 0, reused: 0 };
    if (input.mode !== 'plan') {
      if (summary.conservativeHolds && input.allowConservativeHolds !== true) {
        throw new Error('Explicit conservative hold authorization required');
      }
      // A hold records the sole User verification's existing code. Billing discrepancies remain unresolved and blocked.
      // No winner is selected among Billing accounts; no verification, owner, payment, balance or tenant is updated.
      const before = await prisma.enterpriseSubjectClaim.findMany({ where: { usccKey: { in: reservations.map(row => row.key) } }, orderBy: { usccKey: 'asc' } });
      const beforeGovernance = evidenceSnapshot(initialEvidence, governedVerificationIds);
      try { await prisma.$transaction(async tx => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
        for (const row of reservations) await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(826104, hashtext($1::text))::text', row.key);
        await tx.$executeRawUnsafe('LOCK TABLE user_verifications IN SHARE MODE');
        for (const id of [...new Set(reservations.map(row => row.userId))].sort()) {
          await tx.$queryRawUnsafe('SELECT id FROM users WHERE id=$1 FOR UPDATE', id);
        }
        const history = await tx.userVerification.findMany({ where: { type: 'ENTERPRISE' }, select: { id: true, userId: true, uscc: true, releasedAt: true } });
        if (history.length !== report.counts.verifications) throw new Error('History changed; preparation aborted');
        for (const group of duplicateGroups) {
          const subject = report.subjects.find(row => row.usccKey === group.key);
          const ids = [group.winner.verificationId, ...group.losers.map(row => row.verificationId)].sort();
          for (const id of ids) {
            await tx.$queryRawUnsafe('SELECT id FROM user_verifications WHERE id=$1 FOR UPDATE', id);
            await tx.$queryRawUnsafe('SELECT verification_id FROM enterprise_onboarding_applications WHERE verification_id=$1 FOR UPDATE', id);
            await tx.$queryRawUnsafe('SELECT verification_id FROM enterprise_account_provisionings WHERE verification_id=$1 FOR UPDATE', id);
          }
          for (const userId of [...new Set(subject.verifications.map(row => row.userId))].sort()) {
            await tx.$queryRawUnsafe('SELECT user_id FROM user_identity_states WHERE user_id=$1 FOR UPDATE', userId);
          }
          const currentEvidence = await loadResolutionEvidence(tx, [subject]);
          const currentSubject = { ...subject, verifications: subject.verifications.map(row => ({
            ...row, released: currentEvidence.get(row.verificationId)?.released ?? row.released,
          })) };
          buildEnterpriseSubjectResolutionPlan([currentSubject], [{
            winnerVerificationId: group.winner.verificationId,
            loserVerificationIds: group.losers.map(row => row.verificationId), rule: group.rule,
          }], currentEvidence);
          for (const loser of group.losers) {
            const current = currentEvidence.get(loser.verificationId);
            if (current.released) { summary.duplicateReleasesReused++; continue; }
            const releaseReason = `UAT_DUPLICATE_SUBJECT_RECONCILIATION:${input.operationId}`;
            await tx.userVerification.update({ where: { id: loser.verificationId }, data: {
              releasedAt: new Date(), releaseReason, releaseSlot: loser.verificationId,
            } });
            if (current.applicationStatus === 'AWAITING_PAYMENT') {
              await tx.enterpriseOnboardingApplication.update({ where: { verificationId: loser.verificationId }, data: {
                reviewStatus: 'REJECTED', reviewedBy: `${target.operatorPrefix}:${input.operationId}`,
                reviewedAt: new Date(), rejectCategory: 'provision_conflict',
                rejectReason: 'UAT duplicate enterprise subject reconciled to the retained historical owner',
              } });
            }
            await tx.userVerificationEvent.create({ data: { userId: current.userId, type: 'ENTERPRISE',
              action: 'ENTERPRISE_UAT_DUPLICATE_RELEASED', operatorType: 'SYSTEM',
              operatorId: `${target.operatorPrefix}:${input.operationId}`, detail: {
                verificationId: loser.verificationId, retainedVerificationId: group.winner.verificationId,
                usccKey: group.key, operationId: input.operationId, purpose: target.purpose, rule: group.rule,
              } } });
            summary.duplicatesReleased++;
          }
        }
        for (const row of reservations) {
          await tx.$queryRawUnsafe('SELECT id FROM user_verifications WHERE id=$1 FOR UPDATE', row.verificationId);
          const record = await tx.userVerification.findUnique({ where: { id: row.verificationId } });
          const canonical = keys.normalize(crypto.decrypt(record?.uscc));
          if (!record || record.type !== 'ENTERPRISE' || record.userId !== row.userId || record.releasedAt || !canonical || keys.key(canonical) !== row.key) {
            throw new Error('Historical claim changed; preparation aborted');
          }
          const existing = await tx.enterpriseSubjectClaim.findUnique({ where: { usccKey: row.key } });
          if (existing) {
            if (existing.verificationId !== row.verificationId || existing.userId !== row.userId || existing.releasedAt) throw new Error('Existing claim conflict');
            summary.reused++; continue;
          }
          await tx.enterpriseSubjectClaim.create({ data: { usccKey: row.key, verificationId: row.verificationId, userId: row.userId } });
          await tx.userVerificationEvent.create({ data: { userId: row.userId, type: 'ENTERPRISE',
            action: row.manual ? target.holdAction : target.backfillAction,
            operatorType: 'SYSTEM', operatorId: target.operatorPrefix + ':' + input.operationId,
            detail: { verificationId: row.verificationId, usccKey: row.key, operationId: input.operationId,
              purpose: target.purpose, conservativeHold: row.manual, reasons: row.reasons } } });
          summary.inserted++;
        }
        if (input.mode === 'validate') { const rollback = new Error('Validation rollback'); rollback.code = 'EAC_TEST_VALIDATION_ROLLBACK'; throw rollback; }
      }, { timeout: 15000 }); } catch (error) {
        if (input.mode !== 'validate' || error.code !== 'EAC_TEST_VALIDATION_ROLLBACK') throw error;
        const after = await prisma.enterpriseSubjectClaim.findMany({ where: { usccKey: { in: reservations.map(row => row.key) } }, orderBy: { usccKey: 'asc' } });
        const events = await prisma.userVerificationEvent.count({ where: { operatorId: target.operatorPrefix + ':' + input.operationId } });
        const afterEvidence = await loadResolutionEvidence(prisma, report.subjects);
        if (JSON.stringify(before) !== JSON.stringify(after) || events !== 0
          || JSON.stringify(beforeGovernance) !== JSON.stringify(evidenceSnapshot(afterEvidence, governedVerificationIds))) {
          throw new Error('Rollback proof failed');
        }
        summary.rolledBack = true;
      }
    }
    console.log(JSON.stringify(summary));
  } finally { await prisma.$disconnect(); }
}
main().catch(() => { console.error('Enterprise subject preparation rejected; no account repair performed.'); process.exitCode = 1; });
