'use strict';

const { createHash } = require('node:crypto');
const { buildEnterpriseSubjectResolutionPlan } = require('./enterprise-subject-resolution-policy.cjs');

const TARGET = Object.freeze({
  environment: 'prod-aliyun-beijing',
  namespace: 'raytone-prod-aliyun-beijing',
  database: 'ruidong_console',
  operatorPrefix: 'prod-enablement',
  purpose: 'PRODUCTION_ENABLEMENT',
  backfillAction: 'ENTERPRISE_PROD_SUBJECT_BACKFILLED',
  holdAction: 'ENTERPRISE_PROD_LEGACY_CODE_HELD',
  releaseAction: 'ENTERPRISE_PROD_DUPLICATE_RELEASED',
  releaseReasonPrefix: 'PROD_DUPLICATE_SUBJECT_RECONCILIATION:',
});

const MODES = new Set(['plan', 'validate', 'reserve']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const RESERVE_PHRASE = 'AUTHORIZE_PRODUCTION_ENTERPRISE_SUBJECT_RESERVATION';

function reject(message) {
  throw new Error(`Production enterprise subject preparation rejected: ${message}`);
}

function validateProductionInput(input, env = process.env) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject('JSON object input required');
  if (!MODES.has(input.mode)) reject('mode must be plan, validate, or reserve');
  if (input.environment !== TARGET.environment || input.namespace !== TARGET.namespace
    || input.confirmDatabase !== TARGET.database) {
    reject('explicit production environment, namespace, and database confirmation required');
  }
  if (env.POD_NAMESPACE !== TARGET.namespace) reject('runtime namespace must match the production target');
  if (env.NODE_ENV !== 'production' && env.APP_ENV !== 'production') reject('production runtime marker required');
  if (!UUID.test(input.operationId || '')) reject('stable operation UUID required');
  if (input.resolutions !== undefined && !Array.isArray(input.resolutions)) reject('resolutions must be an array');
  if (input.allowConservativeHolds !== undefined && input.allowConservativeHolds !== true) {
    reject('allowConservativeHolds must be true when supplied');
  }
  if (Object.prototype.hasOwnProperty.call(input, 'usccHmacKey')) {
    reject('HMAC key must be injected by the runtime environment');
  }
  const usccHmacKey = env.ENTERPRISE_USCC_HMAC_KEY;
  if (!SHA256.test(usccHmacKey || '')) reject('dedicated 32-byte hexadecimal HMAC key required');

  if (input.mode !== 'plan' && !SHA256.test(input.expectedPlanSha256 || '')) {
    reject('validate and reserve require the exact plan SHA-256');
  }
  if (input.mode === 'reserve') {
    const authorization = input.authorization;
    if (!authorization || authorization.approved !== true || authorization.phrase !== RESERVE_PHRASE
      || typeof authorization.changeTicket !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/.test(authorization.changeTicket)) {
      reject('reserve requires an approved change ticket and explicit authorization phrase');
    }
  }
  return { ...input, usccHmacKey };
}

function buildProductionPlan(report, options = {}) {
  if (!report || !Array.isArray(report.subjects) || !Array.isArray(report.findings)) {
    reject('invalid audit report');
  }
  const governed = options.allowConservativeHolds === true || (options.resolutions?.length ?? 0) > 0;
  if (governed) {
    if (options.allowConservativeHolds !== true) reject('explicit conservative hold authorization required');
    const result = buildEnterpriseSubjectResolutionPlan(
      report.subjects,
      options.resolutions ?? [],
      options.evidenceByVerification,
      { releaseReasonPrefix: TARGET.releaseReasonPrefix },
    );
    const byKey = new Map(report.subjects.map((subject) => [subject.usccKey, subject]));
    const reservations = result.reservations.map((row) => {
      const subject = byKey.get(row.key);
      const existing = subject?.claim;
      const expectedExisting = Boolean(existing && !existing.releasedAt
        && existing.verificationId === row.verificationId && existing.userId === row.userId);
      if (existing && !expectedExisting) reject('governed subject has a conflicting existing claim');
      return {
        ...row,
        expectedExisting,
        action: row.manual ? TARGET.holdAction : TARGET.backfillAction,
      };
    });
    const duplicateGroups = result.duplicateGroups.map((group) => ({
      key: group.key,
      rule: group.rule,
      winner: { verificationId: group.winner.verificationId, userId: group.winner.userId },
      losers: group.losers.map((row) => ({ verificationId: row.verificationId, userId: row.userId })),
    }));
    const fingerprint = {
      formatVersion: 2,
      complete: report.complete === true,
      findingKinds: report.findings.map((row) => row.kind || 'UNKNOWN').sort(),
      reservations: reservations.map(({ key, verificationId, userId, action }) => ({ key, verificationId, userId, action })),
      duplicateGroups,
      blockers: [],
    };
    return {
      reservations,
      duplicateGroups,
      blockers: [],
      planSha256: createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex'),
    };
  }
  const reservations = [];
  const blockers = [];
  for (const subject of report.subjects) {
    const rows = subject.verifications || [];
    const row = rows.length === 1 ? rows[0] : null;
    const existing = subject.claim;
    const isCandidate = subject.classification === 'CANDIDATE_CLAIM' && subject.candidate
      && row && !row.released && subject.candidate.verificationId === row.verificationId
      && subject.candidate.userId === row.userId && !existing;
    const isExactClaim = subject.classification === 'ALREADY_CLAIMED' && row && !row.released
      && existing && !existing.releasedAt && existing.verificationId === row.verificationId
      && existing.userId === row.userId;
    if (isCandidate || isExactClaim) {
      reservations.push({
        key: subject.usccKey,
        verificationId: row.verificationId,
        userId: row.userId,
        expectedExisting: Boolean(isExactClaim),
        action: TARGET.backfillAction,
      });
      continue;
    }
    blockers.push({
      key: subject.usccKey,
      classification: subject.classification || 'UNKNOWN',
      reasons: [...new Set(subject.reasons || ['UNSAFE_HISTORY_SHAPE'])].sort(),
    });
  }
  reservations.sort((left, right) => left.key.localeCompare(right.key));
  blockers.sort((left, right) => left.key.localeCompare(right.key));
  const fingerprint = {
    formatVersion: 1,
    complete: report.complete === true,
    findingKinds: report.findings.map((row) => row.kind || 'UNKNOWN').sort(),
    // A successful first reserve changes CANDIDATE_CLAIM into ALREADY_CLAIMED.
    // Keep the fingerprint stable across that exact, safe transition so the
    // original approved operation can be replayed without minting a new plan.
    reservations: reservations.map(({ key, verificationId, userId }) => ({ key, verificationId, userId })),
    blockers,
  };
  return {
    reservations,
    duplicateGroups: [],
    blockers,
    planSha256: createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex'),
  };
}

function assertExecutablePlan(report, plan, expectedPlanSha256) {
  if (report.complete !== true) reject('audit is incomplete');
  if (report.findings.length) reject('audit contains structural findings');
  if (plan.blockers.length) reject('manual review subjects remain');
  if (plan.planSha256 !== expectedPlanSha256) reject('plan SHA-256 changed');
}

function assertOperationEvents(events, reservations, mode, operationId, changeTicket) {
  if (!Array.isArray(events) || !Array.isArray(reservations)) reject('invalid operation audit input');
  if (mode === 'validate' && events.length) reject('validation operation UUID was already used');
  const expected = new Map(reservations.map((row) => [row.key, row]));
  const seen = new Set();
  for (const event of events) {
    const detail = event?.detail;
    const row = detail && typeof detail === 'object' ? expected.get(detail.usccKey) : null;
    if (!row || event.action !== (row.action ?? TARGET.backfillAction) || event.userId !== row.userId
      || detail.verificationId !== row.verificationId || detail.operationId !== operationId
      || detail.purpose !== TARGET.purpose || detail.changeTicket !== changeTicket
      || seen.has(detail.usccKey)) {
      reject('operation UUID is already associated with different audit evidence');
    }
    seen.add(detail.usccKey);
  }
}

function assertResolutionEvents(events, duplicateGroups, mode, operationId, changeTicket) {
  if (!Array.isArray(events) || !Array.isArray(duplicateGroups)) reject('invalid resolution audit input');
  if (mode === 'validate' && events.length) reject('validation resolution operation UUID was already used');
  const expected = new Map();
  for (const group of duplicateGroups) {
    for (const loser of group.losers) expected.set(loser.verificationId, { group, loser });
  }
  const seen = new Set();
  for (const event of events) {
    const detail = event?.detail;
    const match = detail && typeof detail === 'object' ? expected.get(detail.verificationId) : null;
    if (!match || event.action !== TARGET.releaseAction || event.userId !== match.loser.userId
      || detail.retainedVerificationId !== match.group.winner.verificationId
      || detail.usccKey !== match.group.key || detail.operationId !== operationId
      || detail.purpose !== TARGET.purpose || detail.rule !== match.group.rule
      || detail.changeTicket !== changeTicket || seen.has(detail.verificationId)) {
      reject('operation UUID is already associated with different resolution evidence');
    }
    seen.add(detail.verificationId);
  }
}

module.exports = {
  RESERVE_PHRASE,
  TARGET,
  assertOperationEvents,
  assertResolutionEvents,
  assertExecutablePlan,
  buildProductionPlan,
  validateProductionInput,
};
