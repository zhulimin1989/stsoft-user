// Production historical subject registration. Never repairs Billing accounts, balances, tenants, or ownership.
require('reflect-metadata');
const fs = require('node:fs');
const { ConfigService } = require('@nestjs/config');
const { PrismaClient } = require('@prisma/client');
const { auditEnterpriseSubjects } = require('../dist/verification/enterprise-subject-audit');
const { CryptoService } = require('../dist/common/security/crypto.service');
const { EnterpriseSubjectKeyService } = require('../dist/verification/enterprise-subject-key.service');
const { BillingInternalClient } = require('../dist/billing/billing-internal.client');
const { BillingEnterpriseAccountClient } = require('../dist/billing/billing-provisioning.client');
const {
  TARGET,
  assertOperationEvents,
  assertResolutionEvents,
  assertExecutablePlan,
  buildProductionPlan,
  validateProductionInput,
} = require('./prod-enterprise-subject-preparation-policy.cjs');

const VALIDATION_ROLLBACK = 'EAC_PROD_VALIDATION_ROLLBACK';

async function loadResolutionEvidence(db, subjects) {
  const verificationIds = subjects.flatMap((subject) => subject.verifications.map((row) => row.verificationId));
  const userIds = [...new Set(subjects.flatMap((subject) => subject.verifications.map((row) => row.userId)))];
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
  const by = (rows, key) => new Map(rows.map((row) => [row[key], row]));
  const verificationById = by(verifications, 'id'), userById = by(users, 'id');
  const applicationByVerification = by(applications, 'verificationId');
  const provisioningByVerification = by(provisionings, 'verificationId');
  const identityByUser = by(identityStates, 'userId');
  return new Map(verificationIds.map((verificationId) => {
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
  return verificationIds.slice().sort().map((id) => evidence.get(id));
}

async function main() {
  const raw = JSON.parse(fs.readFileSync(0, 'utf8'));
  const input = validateProductionInput(raw);
  const config = new ConfigService({ ...process.env, ENTERPRISE_USCC_HMAC_KEY: input.usccHmacKey });
  const prisma = new PrismaClient();
  const keys = new EnterpriseSubjectKeyService(config);
  const crypto = new CryptoService(config);
  const billing = new BillingEnterpriseAccountClient(new BillingInternalClient(config));
  try {
    const [database] = await prisma.$queryRawUnsafe('SELECT current_database() AS name');
    if (database?.name !== TARGET.database) throw new Error('Unexpected production database');

    // Billing reads are deliberately outside the User transaction. Any unavailable, truncated, or
    // contradictory response makes the report incomplete or blocked and therefore non-executable.
    const report = await auditEnterpriseSubjects(prisma, keys, crypto, billing);
    const initialEvidence = await loadResolutionEvidence(prisma, report.subjects);
    const plan = buildProductionPlan(report, {
      allowConservativeHolds: input.allowConservativeHolds === true,
      resolutions: input.resolutions ?? [],
      evidenceByVerification: initialEvidence,
    });
    const governedVerificationIds = plan.duplicateGroups.flatMap((group) => [
      group.winner.verificationId,
      ...group.losers.map((row) => row.verificationId),
    ]);
    const summary = {
      mode: input.mode,
      planSha256: plan.planSha256,
      complete: report.complete,
      records: report.counts.verifications,
      subjects: report.subjects.length,
      candidates: plan.reservations.filter((row) => !row.expectedExisting).length,
      existingClaims: plan.reservations.filter((row) => row.expectedExisting).length,
      manualReview: plan.blockers.length,
      conservativeHolds: plan.reservations.filter((row) => row.manual).length,
      duplicateSubjects: plan.duplicateGroups.length,
      duplicatesReleased: 0,
      duplicateReleasesReused: 0,
      findingKinds: [...new Set(report.findings.map((row) => row.kind))].sort(),
      blockerReasons: [...new Set(plan.blockers.flatMap((row) => row.reasons))].sort(),
      inserted: 0,
      reused: 0,
    };
    if (input.mode === 'plan') {
      console.log(JSON.stringify(summary));
      return;
    }

    assertExecutablePlan(report, plan, input.expectedPlanSha256);
    const keysInPlan = plan.reservations.map((row) => row.key);
    const operatorId = `${TARGET.operatorPrefix}:${input.operationId}`;
    const resolutionOperatorId = `${operatorId}:resolution`;
    const before = await prisma.enterpriseSubjectClaim.findMany({
      where: { usccKey: { in: keysInPlan } }, orderBy: { usccKey: 'asc' },
    });
    const beforeGovernance = evidenceSnapshot(initialEvidence, governedVerificationIds);
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '30s'");
        for (const row of plan.reservations) {
          await tx.$queryRawUnsafe(
            'SELECT pg_advisory_xact_lock(826104, hashtext($1::text))::text', row.key,
          );
        }
        await tx.$executeRawUnsafe('LOCK TABLE user_verifications IN SHARE MODE');
        for (const userId of [...new Set(plan.reservations.map((row) => row.userId))].sort()) {
          await tx.$queryRawUnsafe('SELECT id FROM users WHERE id=$1 FOR UPDATE', userId);
        }
        const operationEvents = await tx.userVerificationEvent.findMany({
          where: { operatorId },
          select: { action: true, userId: true, detail: true },
        });
        assertOperationEvents(
          operationEvents,
          plan.reservations,
          input.mode,
          input.operationId,
          input.authorization?.changeTicket,
        );
        const resolutionEvents = await tx.userVerificationEvent.findMany({
          where: { operatorId: resolutionOperatorId },
          select: { action: true, userId: true, detail: true },
        });
        assertResolutionEvents(
          resolutionEvents,
          plan.duplicateGroups,
          input.mode,
          input.operationId,
          input.authorization?.changeTicket,
        );
        const resolutionEventIds = new Set(resolutionEvents.map((event) => event.detail?.verificationId));
        const history = await tx.userVerification.findMany({
          where: { type: 'ENTERPRISE' },
          select: { id: true, userId: true, uscc: true, releasedAt: true },
        });
        if (history.length !== report.counts.verifications) throw new Error('History changed; preparation aborted');

        for (const group of plan.duplicateGroups) {
          const subject = report.subjects.find((row) => row.usccKey === group.key);
          if (!subject) throw new Error('Resolved subject disappeared; preparation aborted');
          const ids = [group.winner.verificationId, ...group.losers.map((row) => row.verificationId)].sort();
          for (const id of ids) {
            await tx.$queryRawUnsafe('SELECT id FROM user_verifications WHERE id=$1 FOR UPDATE', id);
            await tx.$queryRawUnsafe('SELECT verification_id FROM enterprise_onboarding_applications WHERE verification_id=$1 FOR UPDATE', id);
            await tx.$queryRawUnsafe('SELECT verification_id FROM enterprise_account_provisionings WHERE verification_id=$1 FOR UPDATE', id);
          }
          for (const userId of [...new Set(subject.verifications.map((row) => row.userId))].sort()) {
            await tx.$queryRawUnsafe('SELECT user_id FROM user_identity_states WHERE user_id=$1 FOR UPDATE', userId);
          }
          const currentEvidence = await loadResolutionEvidence(tx, [subject]);
          buildProductionPlan({ ...report, subjects: [{
            ...subject,
            verifications: subject.verifications.map((row) => ({
              ...row,
              released: currentEvidence.get(row.verificationId)?.released ?? row.released,
            })),
          }] }, {
            allowConservativeHolds: true,
            resolutions: [{
              winnerVerificationId: group.winner.verificationId,
              loserVerificationIds: group.losers.map((row) => row.verificationId),
              rule: group.rule,
            }],
            evidenceByVerification: currentEvidence,
          });
          for (const loser of group.losers) {
            const current = currentEvidence.get(loser.verificationId);
            if (!current) throw new Error('Duplicate resolution evidence disappeared');
            if (current.released) {
              if (!resolutionEventIds.has(loser.verificationId)) throw new Error('Released duplicate lacks operation audit evidence');
              summary.duplicateReleasesReused++;
              continue;
            }
            if (resolutionEventIds.has(loser.verificationId)) throw new Error('Resolution audit exists before duplicate release');
            const releaseReason = `${TARGET.releaseReasonPrefix}${input.operationId}`;
            await tx.userVerification.update({ where: { id: loser.verificationId }, data: {
              releasedAt: new Date(), releaseReason, releaseSlot: loser.verificationId,
            } });
            if (current.applicationStatus === 'AWAITING_PAYMENT') {
              await tx.enterpriseOnboardingApplication.update({ where: { verificationId: loser.verificationId }, data: {
                reviewStatus: 'REJECTED', reviewedBy: operatorId, reviewedAt: new Date(),
                rejectCategory: 'provision_conflict',
                rejectReason: 'Production duplicate enterprise subject reconciled to the retained historical owner',
              } });
            }
            await tx.userVerificationEvent.create({ data: {
              userId: loser.userId,
              type: 'ENTERPRISE',
              action: TARGET.releaseAction,
              operatorType: 'SYSTEM',
              operatorId: resolutionOperatorId,
              detail: {
                verificationId: loser.verificationId,
                retainedVerificationId: group.winner.verificationId,
                usccKey: group.key,
                operationId: input.operationId,
                purpose: TARGET.purpose,
                rule: group.rule,
                changeTicket: input.authorization?.changeTicket,
              },
            } });
            summary.duplicatesReleased++;
          }
        }

        for (const row of plan.reservations) {
          await tx.$queryRawUnsafe('SELECT id FROM user_verifications WHERE id=$1 FOR UPDATE', row.verificationId);
          const record = await tx.userVerification.findUnique({ where: { id: row.verificationId } });
          const canonical = keys.normalize(crypto.decrypt(record?.uscc));
          if (!record || record.type !== 'ENTERPRISE' || record.userId !== row.userId || record.releasedAt
            || !canonical || keys.key(canonical) !== row.key) {
            throw new Error('Historical subject changed; preparation aborted');
          }
          const existing = await tx.enterpriseSubjectClaim.findUnique({ where: { usccKey: row.key } });
          if (existing) {
            if (existing.verificationId !== row.verificationId || existing.userId !== row.userId
              || existing.releasedAt) throw new Error('Existing claim conflict');
            summary.reused++;
            continue;
          }
          if (row.expectedExisting) throw new Error('Expected claim disappeared; preparation aborted');
          await tx.enterpriseSubjectClaim.create({
            data: { usccKey: row.key, verificationId: row.verificationId, userId: row.userId },
          });
          await tx.userVerificationEvent.create({ data: {
            userId: row.userId,
            type: 'ENTERPRISE',
            action: row.action ?? TARGET.backfillAction,
            operatorType: 'SYSTEM',
            operatorId,
            detail: {
              verificationId: row.verificationId,
              usccKey: row.key,
              operationId: input.operationId,
              purpose: TARGET.purpose,
              changeTicket: input.authorization?.changeTicket,
            },
          } });
          summary.inserted++;
        }
        if (input.mode === 'validate') {
          const rollback = new Error('Validation rollback');
          rollback.code = VALIDATION_ROLLBACK;
          throw rollback;
        }
      }, { timeout: 45_000 });
    } catch (error) {
      if (input.mode !== 'validate' || error.code !== VALIDATION_ROLLBACK) throw error;
      const after = await prisma.enterpriseSubjectClaim.findMany({
        where: { usccKey: { in: keysInPlan } }, orderBy: { usccKey: 'asc' },
      });
      const events = await prisma.userVerificationEvent.count({ where: { operatorId } });
      const resolutionEvents = await prisma.userVerificationEvent.count({ where: { operatorId: resolutionOperatorId } });
      const afterEvidence = await loadResolutionEvidence(prisma, report.subjects);
      if (JSON.stringify(before) !== JSON.stringify(after) || events !== 0 || resolutionEvents !== 0
        || JSON.stringify(beforeGovernance) !== JSON.stringify(evidenceSnapshot(afterEvidence, governedVerificationIds))) {
        throw new Error('Validation rollback proof failed');
      }
      summary.rolledBack = true;
    }
    console.log(JSON.stringify(summary));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(() => {
  console.error('Production enterprise subject preparation rejected; no account repair performed.');
  process.exitCode = 1;
});
