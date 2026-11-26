const { buildEnterpriseSubjectResolutionPlan } = require('../../scripts/enterprise-subject-resolution-policy.cjs');

const key = 'a'.repeat(64);
const subject = (rows: Array<{ verificationId: string; userId: string; released?: boolean }>) => ({
  usccKey: key, classification: 'MANUAL_REVIEW', reasons: ['DUPLICATE_LIVE_VERIFICATIONS'],
  verifications: rows.map(row => ({ ...row, released: Boolean(row.released) })),
});
const evidence = (id: string, overrides: Record<string, unknown> = {}) => ({
  verificationId: id, userId: `user-${id}`, userActive: true, userDeletedAt: null,
  released: false, releaseReason: null, releaseSlot: 'live', applicationStatus: 'AWAITING_PAYMENT',
  applicationCreatedAt: id === 'winner' ? '2026-01-01T00:00:00.000Z' : '2026-02-01T00:00:00.000Z',
  provisioningStatus: null, currentIdentityVerificationId: null, ...overrides,
});

describe('enterprise subject duplicate resolution policy', () => {
  it('selects the unique ACTIVE provisioning and rejects an arbitrary winner', () => {
    const rows = subject([{ verificationId: 'winner', userId: 'user-winner' }, { verificationId: 'loser', userId: 'user-loser' }]);
    const facts = new Map([
      ['winner', evidence('winner', { applicationStatus: 'APPROVED', provisioningStatus: 'ACTIVE' })],
      ['loser', evidence('loser')],
    ]);
    expect(buildEnterpriseSubjectResolutionPlan([rows], [{ winnerVerificationId: 'winner', loserVerificationIds: ['loser'], rule: 'ACTIVE_PROVISIONING' }], facts)
      .duplicateGroups).toHaveLength(1);
    expect(() => buildEnterpriseSubjectResolutionPlan([rows], [{ winnerVerificationId: 'loser', loserVerificationIds: ['winner'], rule: 'ACTIVE_PROVISIONING' }], facts))
      .toThrow('loser has provisioning history');
  });

  it('uses only the earliest unpaid application when no provisioning exists', () => {
    const rows = subject([{ verificationId: 'winner', userId: 'user-winner' }, { verificationId: 'loser', userId: 'user-loser' }]);
    const facts = new Map([['winner', evidence('winner')], ['loser', evidence('loser')]]);
    const result = buildEnterpriseSubjectResolutionPlan([rows], [{ winnerVerificationId: 'winner', loserVerificationIds: ['loser'], rule: 'EARLIEST_IN_PROGRESS' }], facts);
    expect(result.reservations[0]).toMatchObject({ verificationId: 'winner', manual: true });
    expect(() => buildEnterpriseSubjectResolutionPlan([rows], [{ winnerVerificationId: 'loser', loserVerificationIds: ['winner'], rule: 'EARLIEST_IN_PROGRESS' }], facts))
      .toThrow('EARLIEST_IN_PROGRESS winner');
  });

  it('requires an exact mapping and refuses a loser with provisioning or active identity state', () => {
    const rows = subject([{ verificationId: 'winner', userId: 'user-winner' }, { verificationId: 'loser', userId: 'user-loser' }]);
    const resolution = [{ winnerVerificationId: 'winner', loserVerificationIds: ['loser'], rule: 'EARLIEST_IN_PROGRESS' }];
    expect(() => buildEnterpriseSubjectResolutionPlan([rows], [], new Map())).toThrow('explicit resolution required');
    expect(() => buildEnterpriseSubjectResolutionPlan([rows], resolution, new Map([
      ['winner', evidence('winner')], ['loser', evidence('loser', { currentIdentityVerificationId: 'loser' })],
    ]))).toThrow('identity state');
  });

  it('accepts only a previously released loser carrying named governance evidence', () => {
    const rows = subject([{ verificationId: 'winner', userId: 'user-winner' }, { verificationId: 'loser', userId: 'user-loser', released: true }]);
    const resolution = [{ winnerVerificationId: 'winner', loserVerificationIds: ['loser'], rule: 'EARLIEST_IN_PROGRESS' }];
    const facts = new Map([
      ['winner', evidence('winner')],
      ['loser', evidence('loser', { released: true, releaseSlot: 'loser', releaseReason: 'UAT_DUPLICATE_SUBJECT_RECONCILIATION:operation' })],
    ]);
    expect(buildEnterpriseSubjectResolutionPlan([rows], resolution, facts).duplicateGroups[0].losers[0].released).toBe(true);
    facts.set('loser', evidence('loser', { released: true, releaseSlot: 'loser', releaseReason: 'manual' }));
    expect(() => buildEnterpriseSubjectResolutionPlan([rows], resolution, facts)).toThrow('named governance evidence');
  });

  it('accepts only the explicitly configured production release evidence', () => {
    const rows = subject([{ verificationId: 'winner', userId: 'user-winner' }, { verificationId: 'loser', userId: 'user-loser', released: true }]);
    const resolution = [{ winnerVerificationId: 'winner', loserVerificationIds: ['loser'], rule: 'EARLIEST_IN_PROGRESS' }];
    const facts = new Map([
      ['winner', evidence('winner')],
      ['loser', evidence('loser', { released: true, releaseSlot: 'loser', releaseReason: 'PROD_DUPLICATE_SUBJECT_RECONCILIATION:operation' })],
    ]);
    expect(buildEnterpriseSubjectResolutionPlan([rows], resolution, facts, {
      releaseReasonPrefix: 'PROD_DUPLICATE_SUBJECT_RECONCILIATION:',
    }).duplicateGroups).toHaveLength(1);
    expect(() => buildEnterpriseSubjectResolutionPlan([rows], resolution, facts)).toThrow('named governance evidence');
  });
});
