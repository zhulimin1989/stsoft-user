import { AlertTriangle, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CreditsSummary } from "@ruidong/shared";
import { formatCurrencyDetail } from "@/lib/format";
import { cn } from "@/lib/utils";

const INTERNAL_EVIDENCE_STATUSES = new Set([
  "EVIDENCE_PENDING",
]);
const DEBT_STATUSES = new Set(["DEBT_OPEN", "PAST_DUE"]);
const RESTRICTED_STATUSES = new Set([
  "RESTRICTED",
  "SUSPENDED",
  "BLOCKED",
  "CLOSED",
  "QUARANTINED",
  "DEBT_OPEN",
  "PAST_DUE",
]);
const RESTRICTED_ACTIONS = new Set([
  "BLOCK",
  "BLOCKED",
  "SUSPEND",
  "SUSPENDED",
  "FAIL_CLOSED",
  "DISABLE_KEYS",
  "CLOSE_KEYS",
  "DENY",
  "RESTRICT",
  "RESTRICTED",
]);

type MoneyValue = {
  amount: number;
  formatted: string;
};

export type BillingAccountNoticeState = {
  openDebt: MoneyValue | null;
  approvedReceivable: MoneyValue | null;
  unapprovedDebt: MoneyValue | null;
  fundingClassificationIncomplete: boolean;
  receivableOpen: boolean;
  debtOpen: boolean;
  restricted: boolean;
  canViewFinancialDetails: boolean;
};

function normalizedStatus(value: string | null | undefined) {
  return value?.trim().toUpperCase().replace(/[\s-]+/g, "_") ?? "";
}

function positiveMoney(
  amount: string | number | null | undefined,
  usd: number | null | undefined,
  cents: number | null | undefined,
  currency: string | undefined,
): MoneyValue | null {
  for (const exactAmount of [amount, usd]) {
    const numericAmount = Number(exactAmount);
    if (Number.isFinite(numericAmount) && numericAmount > 0) {
      return {
        amount: numericAmount,
        formatted: formatCurrencyDetail(exactAmount, currency),
      };
    }
  }

  const numericCents = Number(cents);
  if (Number.isFinite(numericCents) && numericCents > 0) {
    return {
      amount: numericCents / 100,
      formatted: formatCurrencyDetail(numericCents / 100, currency),
    };
  }
  return null;
}

export function resolveBillingAccountNoticeState(
  summary: CreditsSummary | null | undefined,
): BillingAccountNoticeState {
  // Billing derives this capability from the anchored billing subject. Never
  // infer owner visibility from a client-side role or the presence of amounts.
  const canViewFinancialDetails = summary?.subject?.canRecharge === true;
  const openDebt = positiveMoney(
    summary?.openDebtAmount,
    summary?.openDebtUsd,
    summary?.openDebtCents,
    summary?.currency,
  );
  const approvedReceivable = positiveMoney(
    summary?.approvedReceivableOutstandingAmount,
    summary?.approvedReceivableOutstandingUsd,
    summary?.approvedReceivableOutstandingCents,
    summary?.currency,
  );
  const unapprovedDebt = positiveMoney(
    summary?.unapprovedDebtOutstandingAmount,
    summary?.unapprovedDebtOutstandingUsd,
    summary?.unapprovedDebtOutstandingCents,
    summary?.currency,
  );
  const hasEnterpriseFundingBreakdown =
    summary?.enterpriseFundingClassificationComplete !== undefined
    || summary?.approvedReceivableOutstandingAmount !== undefined
    || summary?.approvedReceivableOutstandingUsd !== undefined
    || summary?.approvedReceivableOutstandingCents !== undefined
    || summary?.unapprovedDebtOutstandingAmount !== undefined
    || summary?.unapprovedDebtOutstandingUsd !== undefined
    || summary?.unapprovedDebtOutstandingCents !== undefined;
  // openDebt includes the unapproved enterprise amount. Only retain a positive
  // remainder so the same authoritative debt is not rendered twice. This is
  // arithmetic over Billing-owned classifications, never a balance inference.
  const otherOpenDebt = openDebt && hasEnterpriseFundingBreakdown
    ? positiveMoney(
        Math.max(0, openDebt.amount - (unapprovedDebt?.amount ?? 0)),
        undefined,
        undefined,
        summary?.currency,
      )
    : openDebt;
  const fundingClassificationIncomplete = canViewFinancialDetails
    && summary?.enterpriseFundingClassificationComplete === false;
  const accessStatus = normalizedStatus(summary?.accessStatus);
  const rawPolicyStatus = normalizedStatus(summary?.creditPolicy?.status);
  // Provider evidence review is an internal reconciliation concern. Even
  // during a rolling deploy with an older Billing response, it must not become
  // a customer-facing debt or restriction notice through creditPolicy.
  const internalEvidencePolicy = INTERNAL_EVIDENCE_STATUSES.has(rawPolicyStatus);
  const policyStatus = internalEvidencePolicy ? "" : rawPolicyStatus;
  const policyAction = internalEvidencePolicy
    ? ""
    : normalizedStatus(summary?.creditPolicy?.action);

  const receivableOpen = approvedReceivable !== null || fundingClassificationIncomplete;
  const debtOpen = unapprovedDebt !== null
    || otherOpenDebt !== null
    || DEBT_STATUSES.has(accessStatus)
    || DEBT_STATUSES.has(policyStatus);
  const restricted = RESTRICTED_STATUSES.has(accessStatus)
    || RESTRICTED_STATUSES.has(policyStatus)
    || RESTRICTED_ACTIONS.has(policyAction);

  return {
    openDebt: otherOpenDebt,
    approvedReceivable,
    unapprovedDebt,
    fundingClassificationIncomplete,
    receivableOpen,
    debtOpen,
    restricted,
    canViewFinancialDetails,
  };
}

export function BillingAccountStatusNotice({
  summary,
  className,
}: {
  summary: CreditsSummary | null | undefined;
  className?: string;
}) {
  const { t } = useTranslation();
  const state = resolveBillingAccountNoticeState(summary);

  if (!state.receivableOpen && !state.debtOpen && !state.restricted) return null;

  const severity = state.restricted || state.debtOpen ? "critical" : "warning";
  const Icon = state.restricted ? ShieldAlert : AlertTriangle;
  const titleKey = state.restricted
    ? "billing.accountStatus.restricted.title"
    : state.debtOpen
      ? "billing.accountStatus.debt.title"
      : state.approvedReceivable
        ? "billing.accountStatus.receivable.title"
        : "billing.accountStatus.receivable.reviewTitle";
  const debtDescription = !state.debtOpen
    ? null
    : state.canViewFinancialDetails
      ? state.openDebt
        ? t("billing.accountStatus.debt.owner", { amount: state.openDebt.formatted })
        : state.unapprovedDebt
          ? null
          : t("billing.accountStatus.debt.ownerUnknown")
      : t("billing.accountStatus.debt.member");
  const approvedReceivableDescription = !state.approvedReceivable
    ? null
    : state.canViewFinancialDetails
      ? t("billing.accountStatus.receivable.owner", {
          amount: state.approvedReceivable.formatted,
        })
      : t("billing.accountStatus.receivable.member");
  const unapprovedDebtDescription = !state.unapprovedDebt
    ? null
    : state.canViewFinancialDetails
      ? t("billing.accountStatus.debt.unapproved", {
          amount: state.unapprovedDebt.formatted,
        })
      : null;

  return (
    <section
      role={severity === "critical" ? "alert" : "status"}
      aria-live={severity === "critical" ? "assertive" : "polite"}
      data-testid="billing-account-status-notice"
      data-severity={severity}
      className={cn(
        "rounded-lg border px-4 py-3",
        severity === "critical"
          ? "border-red-200 bg-red-50 text-red-900"
          : "border-amber-200 bg-amber-50 text-amber-950",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-semibold">{t(titleKey)}</p>
          <ul className="mt-1 space-y-1 text-sm leading-5">
            {approvedReceivableDescription ? <li>{approvedReceivableDescription}</li> : null}
            {unapprovedDebtDescription ? <li>{unapprovedDebtDescription}</li> : null}
            {debtDescription ? <li>{debtDescription}</li> : null}
            {state.fundingClassificationIncomplete ? (
              <li>{t("billing.accountStatus.receivable.classificationIncomplete")}</li>
            ) : null}
            {state.restricted ? (
              <li>{t("billing.accountStatus.restricted.description")}</li>
            ) : null}
          </ul>
        </div>
      </div>
    </section>
  );
}
