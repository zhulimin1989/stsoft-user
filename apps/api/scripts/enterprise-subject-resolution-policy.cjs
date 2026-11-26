'use strict';

const RULES = new Set(['ACTIVE_PROVISIONING', 'EARLIEST_IN_PROGRESS']);

function reject(message) {
  throw new Error(`Duplicate subject resolution rejected: ${message}`);
}

function sameIds(actual, expected) {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

function buildEnterpriseSubjectResolutionPlan(subjects, resolutions, evidenceByVerification, options = {}) {
  if (!Array.isArray(subjects) || !Array.isArray(resolutions) || !(evidenceByVerification instanceof Map)) {
    reject('invalid policy input');
  }
  const releaseReasonPrefix = options.releaseReasonPrefix ?? 'UAT_DUPLICATE_SUBJECT_RECONCILIATION:';
  if (typeof releaseReasonPrefix !== 'string' || !/^[A-Z0-9_:-]{8,96}$/.test(releaseReasonPrefix)) {
    reject('invalid release reason prefix');
  }
  const byWinner = new Map();
  for (const resolution of resolutions) {
    if (!resolution || typeof resolution.winnerVerificationId !== 'string'
      || !Array.isArray(resolution.loserVerificationIds) || !RULES.has(resolution.rule)) {
      reject('invalid resolution shape');
    }
    if (byWinner.has(resolution.winnerVerificationId)) reject('duplicate winner mapping');
    const losers = [...new Set(resolution.loserVerificationIds)].sort();
    if (!losers.length || losers.includes(resolution.winnerVerificationId)) reject('invalid loser mapping');
    byWinner.set(resolution.winnerVerificationId, { ...resolution, loserVerificationIds: losers });
  }

  const usedWinners = new Set();
  const reservations = [];
  const duplicateGroups = [];
  for (const subject of subjects) {
    const rows = subject.verifications ?? [];
    const simple = rows.length === 1 && !rows[0].released;
    if (simple) {
      const row = rows[0];
      reservations.push({ key: subject.usccKey, verificationId: row.verificationId, userId: row.userId,
        manual: subject.classification === 'MANUAL_REVIEW', reasons: subject.reasons });
      continue;
    }

    const resolution = [...byWinner.values()].find(item => rows.some(row => row.verificationId === item.winnerVerificationId));
    if (!resolution) reject(`explicit resolution required for subject ${subject.usccKey.slice(0, 12)}`);
    if (usedWinners.has(resolution.winnerVerificationId)) reject('resolution matched more than one subject');
    usedWinners.add(resolution.winnerVerificationId);

    const rowIds = rows.map(row => row.verificationId).sort();
    const mappedIds = [resolution.winnerVerificationId, ...resolution.loserVerificationIds].sort();
    if (!sameIds(rowIds, mappedIds)) reject('resolution must name every and only verification in the subject');
    const winner = rows.find(row => row.verificationId === resolution.winnerVerificationId);
    if (!winner || winner.released) reject('winner must be the sole retained live verification');

    const evidence = rows.map(row => {
      const value = evidenceByVerification.get(row.verificationId);
      if (!value || value.userId !== row.userId) reject('missing or mismatched evidence');
      return value;
    });
    const winnerEvidence = evidenceByVerification.get(winner.verificationId);
    const losers = evidence.filter(value => value.verificationId !== winner.verificationId);
    if (!winnerEvidence.userActive || winnerEvidence.userDeletedAt) reject('winner user is inactive');
    if (losers.some(value => value.provisioningStatus)) reject('a loser has provisioning history');
    if (losers.some(value => value.currentIdentityVerificationId === value.verificationId)) {
      reject('a loser is still the user identity state');
    }
    for (const loser of losers.filter(value => value.released)) {
      if (loser.releaseSlot !== loser.verificationId
        || !String(loser.releaseReason ?? '').startsWith(releaseReasonPrefix)) {
        reject('existing loser release lacks the named governance evidence');
      }
    }

    if (resolution.rule === 'ACTIVE_PROVISIONING') {
      const active = evidence.filter(value => value.provisioningStatus === 'ACTIVE');
      if (active.length !== 1 || active[0].verificationId !== winner.verificationId
        || winnerEvidence.applicationStatus !== 'APPROVED') {
        reject('ACTIVE_PROVISIONING winner evidence is not unique and complete');
      }
    } else {
      if (evidence.some(value => value.provisioningStatus)) reject('in-progress rule cannot override provisioning history');
      if (evidence.some(value => !['AWAITING_PAYMENT', 'REJECTED'].includes(value.applicationStatus))) {
        reject('in-progress rule requires only unpaid or already rejected applications');
      }
      const ordered = [...evidence].sort((left, right) => {
        const time = new Date(left.applicationCreatedAt).getTime() - new Date(right.applicationCreatedAt).getTime();
        return time || left.verificationId.localeCompare(right.verificationId);
      });
      if (ordered[0]?.verificationId !== winner.verificationId
        || winnerEvidence.applicationStatus !== 'AWAITING_PAYMENT') {
        reject('EARLIEST_IN_PROGRESS winner must be the earliest unpaid application');
      }
    }

    duplicateGroups.push({ key: subject.usccKey, rule: resolution.rule, winner: winnerEvidence, losers });
    reservations.push({ key: subject.usccKey, verificationId: winner.verificationId, userId: winner.userId,
      manual: true, reasons: [...new Set([...(subject.reasons ?? []), `EXPLICIT_${resolution.rule}`])].sort() });
  }
  if (usedWinners.size !== resolutions.length) reject('unused resolution mapping');
  return { reservations: reservations.sort((left, right) => left.key.localeCompare(right.key)), duplicateGroups };
}

module.exports = { buildEnterpriseSubjectResolutionPlan };
