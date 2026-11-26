import type { CreditsSummary, Tenant } from "@ruidong/shared";

type TenantSubject = Pick<Tenant, "type"> | null | undefined;
type CreditsSummarySubject = Partial<Pick<
  CreditsSummary,
  "billingAccountType" | "creditLimitCents" | "balanceCents" | "accountBalanceCents"
>> | null | undefined;

export function isEnterpriseBillingSubject(
  summary: CreditsSummarySubject,
  currentTenant: TenantSubject,
) {
  return currentTenant?.type === "enterprise" && summary?.billingAccountType === "enterprise";
}

export function hasEnterpriseCreditLimitUi(
  summary: CreditsSummarySubject,
  currentTenant: TenantSubject,
) {
  return isEnterpriseBillingSubject(summary, currentTenant) && (summary?.creditLimitCents ?? 0) > 0;
}

export function getVisibleBalanceCents(
  summary: CreditsSummarySubject,
  currentTenant: TenantSubject,
) {
  if (isEnterpriseBillingSubject(summary, currentTenant)) {
    return summary?.balanceCents ?? 0;
  }

  return summary?.accountBalanceCents ?? summary?.balanceCents ?? 0;
}
