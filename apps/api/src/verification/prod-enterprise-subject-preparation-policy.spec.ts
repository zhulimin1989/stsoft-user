const {
  RESERVE_PHRASE,
  TARGET,
  assertOperationEvents,
  assertResolutionEvents,
  assertExecutablePlan,
  buildProductionPlan,
  validateProductionInput,
} = require('../../scripts/prod-enterprise-subject-preparation-policy.cjs');

export {};

const key = 'a'.repeat(64);
const operationId = '11111111-1111-4111-8111-111111111111';
const env = {
  NODE_ENV: 'production', POD_NAMESPACE: TARGET.namespace, ENTERPRISE_USCC_HMAC_KEY: 'b'.repeat(64),
};
const baseInput = {
  mode: 'plan', environment: TARGET.environment, namespace: TARGET.namespace,
  confirmDatabase: TARGET.database, operationId,
};
const row = { verificationId: 'verification-1', userId: 'user-1', released: false };
const manualEvidence = (verificationId: string, overrides: Record<string, unknown> = {}) => ({
  verificationId,
  userId: `user-${verificationId}`,
  userActive: true,
  userDeletedAt: null,
  released: false,
  releaseReason: null,
  releaseSlot: 'live',
  applicationStatus: 'AWAITING_PAYMENT',
  applicationCreatedAt: verificationId === 'winner' ? '2026-01-01T00:00:00.000Z' : '2026-02-01T00:00:00.000Z',
  provisioningStatus: null,
  currentIdentityVerificationId: null,
  ...overrides,
});

describe('production enterprise subject preparation policy', () => {
  it('requires exact runtime and target guards even for the read-only plan', () => {
    expect(() => validateProductionInput(baseInput, { ...env, POD_NAMESPACE: 'raytone-nprod' })).toThrow(/runtime namespace/);
    expect(() => validateProductionInput({ ...baseInput, confirmDatabase: 'other' }, env)).toThrow(/database confirmation/);
    expect(() => validateProductionInput(baseInput, { ...env, NODE_ENV: 'test' })).toThrow(/runtime marker/);
    expect(() => validateProductionInput({ ...baseInput, usccHmacKey: 'c'.repeat(64) }, env)).toThrow(/runtime environment/);
    expect(() => validateProductionInput({ ...baseInput, resolutions: {} }, env)).toThrow(/resolutions must be an array/);
    expect(() => validateProductionInput({ ...baseInput, allowConservativeHolds: false }, env)).toThrow(/must be true/);
  });

  it('requires a stable plan fingerprint before validate', () => {
    expect(() => validateProductionInput({ ...baseInput, mode: 'validate' }, env)).toThrow(/plan SHA-256/);
    expect(validateProductionInput({ ...baseInput, mode: 'validate', expectedPlanSha256: 'c'.repeat(64) }, env))
      .toMatchObject({ mode: 'validate', usccHmacKey: 'b'.repeat(64) });
  });

  it('requires an explicit production write authorization and change ticket', () => {
    const reserve = { ...baseInput, mode: 'reserve', expectedPlanSha256: 'c'.repeat(64) };
    expect(() => validateProductionInput(reserve, env)).toThrow(/authorization phrase/);
    expect(validateProductionInput({ ...reserve, authorization: {
      approved: true, phrase: RESERVE_PHRASE, changeTicket: 'CHG-2026-001',
    } }, env)).toMatchObject({ mode: 'reserve' });
  });

  it('plans only a single live unambiguous candidate or an exact existing claim', () => {
    const report = { complete: true, findings: [], subjects: [
      { usccKey: key, classification: 'CANDIDATE_CLAIM', reasons: [], candidate: row,
        claim: null, verifications: [row] },
      { usccKey: 'b'.repeat(64), classification: 'ALREADY_CLAIMED', reasons: [], candidate: row,
        claim: { verificationId: row.verificationId, userId: row.userId, releasedAt: null }, verifications: [row] },
    ] };
    const plan = buildProductionPlan(report);
    expect(plan.reservations).toHaveLength(2);
    expect(plan.blockers).toHaveLength(0);
    expect(plan.planSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the approved plan stable after its candidate becomes the exact claim', () => {
    const candidate = { complete: true, findings: [], subjects: [{
      usccKey: key, classification: 'CANDIDATE_CLAIM', reasons: [], candidate: row,
      claim: null, verifications: [row],
    }] };
    const claimed = { complete: true, findings: [], subjects: [{
      usccKey: key, classification: 'ALREADY_CLAIMED', reasons: [], candidate: row,
      claim: { verificationId: row.verificationId, userId: row.userId, releasedAt: null },
      verifications: [row],
    }] };
    expect(buildProductionPlan(candidate).planSha256).toBe(buildProductionPlan(claimed).planSha256);
  });

  it('turns a single manual-review subject into an explicit conservative hold', () => {
    const report = { complete: true, findings: [], subjects: [{
      usccKey: key,
      classification: 'MANUAL_REVIEW',
      reasons: ['REJECTED_REQUIRES_EVIDENCE'],
      candidate: null,
      claim: null,
      verifications: [row],
    }] };
    const plan = buildProductionPlan(report, {
      allowConservativeHolds: true,
      resolutions: [],
      evidenceByVerification: new Map([[row.verificationId, manualEvidence(row.verificationId, { userId: row.userId })]]),
    });
    expect(plan.blockers).toEqual([]);
    expect(plan.reservations).toEqual([expect.objectContaining({
      key,
      verificationId: row.verificationId,
      userId: row.userId,
      manual: true,
      action: TARGET.holdAction,
    })]);
  });

  it('keeps duplicate governance stable after the loser is released and the winner is claimed', () => {
    const loser = { verificationId: 'loser', userId: 'user-loser', released: false };
    const duplicate = {
      usccKey: key,
      classification: 'MANUAL_REVIEW',
      reasons: ['DUPLICATE_LIVE_VERIFICATIONS'],
      candidate: null,
      claim: null,
      verifications: [
        { verificationId: 'winner', userId: 'user-winner', released: false },
        loser,
      ],
    };
    const resolution = [{
      winnerVerificationId: 'winner',
      loserVerificationIds: ['loser'],
      rule: 'EARLIEST_IN_PROGRESS',
    }];
    const beforeEvidence = new Map([
      ['winner', manualEvidence('winner')],
      ['loser', manualEvidence('loser')],
    ]);
    const before = buildProductionPlan({ complete: true, findings: [], subjects: [duplicate] }, {
      allowConservativeHolds: true,
      resolutions: resolution,
      evidenceByVerification: beforeEvidence,
    });
    const after = buildProductionPlan({ complete: true, findings: [], subjects: [{
      ...duplicate,
      claim: { verificationId: 'winner', userId: 'user-winner', releasedAt: null },
      verifications: [duplicate.verifications[0], { ...loser, released: true }],
    }] }, {
      allowConservativeHolds: true,
      resolutions: resolution,
      evidenceByVerification: new Map([
        ['winner', manualEvidence('winner')],
        ['loser', manualEvidence('loser', {
          released: true,
          releaseSlot: 'loser',
          releaseReason: `${TARGET.releaseReasonPrefix}${operationId}`,
        })],
      ]),
    });
    expect(before.planSha256).toBe(after.planSha256);
    expect(before.duplicateGroups).toEqual(after.duplicateGroups);
    expect(before.reservations[0]).toMatchObject({
      verificationId: 'winner',
      action: TARGET.holdAction,
      manual: true,
    });
  });

  it('blocks duplicates, released history, dependency ambiguity, and structural findings', () => {
    const report = { complete: false, findings: [{ kind: 'ORPHAN' }], subjects: [{
      usccKey: key, classification: 'MANUAL_REVIEW', reasons: ['BILLING_DEPENDENCY_UNAVAILABLE'],
      candidate: null, claim: null, verifications: [row, { ...row, verificationId: 'verification-2' }],
    }] };
    const plan = buildProductionPlan(report);
    expect(plan.reservations).toHaveLength(0);
    expect(plan.blockers).toHaveLength(1);
    expect(() => assertExecutablePlan(report, plan, plan.planSha256)).toThrow(/audit is incomplete/);
  });

  it('rejects an outdated plan fingerprint', () => {
    const report = { complete: true, findings: [], subjects: [] };
    const plan = buildProductionPlan(report);
    expect(() => assertExecutablePlan(report, plan, 'd'.repeat(64))).toThrow(/plan SHA-256 changed/);
  });

  it('allows only matching audit evidence when the same reserve operation is replayed', () => {
    const reservations = [{ key, verificationId: row.verificationId, userId: row.userId }];
    const event = { action: TARGET.backfillAction, userId: row.userId, detail: {
      usccKey: key, verificationId: row.verificationId, operationId,
      purpose: TARGET.purpose, changeTicket: 'CHG-2026-001',
    } };
    expect(() => assertOperationEvents(
      [event], reservations, 'reserve', operationId, 'CHG-2026-001',
    )).not.toThrow();
    expect(() => assertOperationEvents(
      [{ ...event, detail: { ...event.detail, usccKey: 'd'.repeat(64) } }],
      reservations, 'reserve', operationId, 'CHG-2026-001',
    )).toThrow(/different audit evidence/);
    expect(() => assertOperationEvents(
      [event], reservations, 'validate', operationId, undefined,
    )).toThrow(/already used/);
  });

  it('allows only matching duplicate-release audit evidence on replay', () => {
    const groups = [{
      key,
      rule: 'EARLIEST_IN_PROGRESS',
      winner: { verificationId: 'winner', userId: 'user-winner' },
      losers: [{ verificationId: 'loser', userId: 'user-loser' }],
    }];
    const event = {
      action: TARGET.releaseAction,
      userId: 'user-loser',
      detail: {
        verificationId: 'loser',
        retainedVerificationId: 'winner',
        usccKey: key,
        operationId,
        purpose: TARGET.purpose,
        rule: 'EARLIEST_IN_PROGRESS',
        changeTicket: 'CHG-2026-001',
      },
    };
    expect(() => assertResolutionEvents([event], groups, 'reserve', operationId, 'CHG-2026-001')).not.toThrow();
    expect(() => assertResolutionEvents([
      { ...event, detail: { ...event.detail, retainedVerificationId: 'other' } },
    ], groups, 'reserve', operationId, 'CHG-2026-001')).toThrow(/different resolution evidence/);
    expect(() => assertResolutionEvents([event], groups, 'validate', operationId, undefined)).toThrow(/already used/);
  });
});
