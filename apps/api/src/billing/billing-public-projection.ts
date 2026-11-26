const INTERNAL_USAGE_EVIDENCE_FIELDS = [
  'pendingUsageCount',
  'pendingHoldCents',
  'pendingHoldUsd',
  'pendingHoldAmount',
  'pendingExposureCents',
  'pendingExposureUsd',
  'pendingExposureAmount',
] as const;

const INTERNAL_EVIDENCE_STATUSES = new Set([
  'EVIDENCE_PENDING',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizedStatus(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().toUpperCase().replace(/[\s-]+/g, '_')
    : '';
}

/**
 * Keep provider evidence reconciliation internal to Billing while preserving
 * customer financial facts such as settled debt, receivables and access state.
 */
export function projectPublicCreditsSummaryEnvelope(payload: unknown): unknown {
  if (!isRecord(payload) || !isRecord(payload.data)) return payload;

  const data = { ...payload.data };
  for (const field of INTERNAL_USAGE_EVIDENCE_FIELDS) delete data[field];

  if (INTERNAL_EVIDENCE_STATUSES.has(normalizedStatus(data.accessStatus))) {
    delete data.accessStatus;
  }

  if (
    isRecord(data.creditPolicy)
    && INTERNAL_EVIDENCE_STATUSES.has(normalizedStatus(data.creditPolicy.status))
  ) {
    delete data.creditPolicy;
  } else if (isRecord(data.creditPolicy)) {
    const creditPolicy = { ...data.creditPolicy };
    delete creditPolicy.reason;
    data.creditPolicy = creditPolicy;
  }

  return { ...payload, data };
}
