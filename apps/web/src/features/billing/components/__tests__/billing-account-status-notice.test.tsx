import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { CreditsSummary } from "@ruidong/shared";
import i18n from "@/i18n";
import {
  BillingAccountStatusNotice,
  resolveBillingAccountNoticeState,
} from "../billing-account-status-notice";

function summary(overrides: Partial<CreditsSummary> = {}): CreditsSummary {
  return {
    balanceCents: 10_000,
    usedThisMonthCents: 0,
    totalGrantedCents: 10_000,
    currency: "USD",
    subject: {
      tenantId: "tenant-1",
      billingAccountId: "account-1",
      accountType: "personal",
      accountName: "Test account",
      canRecharge: true,
    },
    ...overrides,
  };
}

describe("BillingAccountStatusNotice", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("stays hidden for legacy settled-only summaries", () => {
    const { container } = render(<BillingAccountStatusNotice summary={summary()} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("does not infer receivables from a negative balance or the current credit configuration", () => {
    const { container } = render(
      <BillingAccountStatusNotice
        summary={summary({
          billingAccountType: "ENTERPRISE",
          accountBalanceAmount: "-8.00",
          creditLimitAmount: "0",
          creditStatus: "INACTIVE",
        })}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("keeps occurrence-time approved receivables visible after the current credit line expires", () => {
    render(
      <BillingAccountStatusNotice
        summary={summary({
          billingAccountType: "ENTERPRISE",
          creditLimitAmount: "0",
          creditStatus: "INACTIVE",
          creditExpiresAt: "2026-07-31T23:59:59.000Z",
          approvedReceivableOutstandingAmount: "8.00",
          unapprovedDebtOutstandingAmount: "0",
          enterpriseFundingClassificationComplete: true,
        })}
      />,
    );

    expect(screen.getByText("Enterprise credit balance is payable")).toBeInTheDocument();
    expect(screen.getByText(/approved receivable.*\$8.*current credit line is inactive or expired/i)).toBeInTheDocument();
    expect(screen.queryByText("This account has an outstanding balance")).not.toBeInTheDocument();
  });

  it("separates unapproved debt from approved receivables without repeating openDebt", () => {
    render(
      <BillingAccountStatusNotice
        summary={summary({
          billingAccountType: "ENTERPRISE",
          approvedReceivableOutstandingAmount: "8.00",
          unapprovedDebtOutstandingAmount: "3.75",
          enterpriseFundingClassificationComplete: true,
          openDebtAmount: "3.75",
        })}
      />,
    );

    expect(screen.getByText(/approved receivable.*\$8/i)).toBeInTheDocument();
    expect(screen.getByText(/\$3\.75.*outside.*approved credit terms/i)).toBeInTheDocument();
    expect(screen.queryByText(/outstanding balance is \$3\.75/i)).not.toBeInTheDocument();
  });

  it("warns owners when legacy outstanding funding classifications are incomplete", () => {
    render(
      <BillingAccountStatusNotice
        summary={summary({
          billingAccountType: "ENTERPRISE",
          enterpriseFundingClassificationComplete: false,
        })}
      />,
    );

    expect(screen.getByText(/legacy outstanding entries.*provable funding classification/i)).toBeInTheDocument();
  });

  it("ignores legacy provider evidence fields and policy outcomes", () => {
    const evidenceOnly = summary({
      creditPolicy: { status: "EVIDENCE_PENDING", action: "FAIL_CLOSED" },
    }) as CreditsSummary & Record<string, unknown>;
    evidenceOnly.pendingUsageCount = 2;
    evidenceOnly.pendingHoldAmount = "1.25";
    evidenceOnly.pendingExposureAmount = "0.50";

    const { container } = render(<BillingAccountStatusNotice summary={evidenceOnly} />);

    expect(container).toBeEmptyDOMElement();
    expect(resolveBillingAccountNoticeState(evidenceOnly).restricted).toBe(false);
  });

  it("hides debt amounts from non-owner members", () => {
    render(
      <BillingAccountStatusNotice
        summary={summary({
          subject: {
            tenantId: "tenant-1",
            billingAccountId: "account-1",
            accountType: "enterprise",
            accountName: "Member account",
            canRecharge: false,
          },
          openDebtCents: 375,
          approvedReceivableOutstandingCents: 800,
          unapprovedDebtOutstandingCents: 375,
          enterpriseFundingClassificationComplete: true,
          accessStatus: "RESTRICTED",
          creditPolicy: {
            status: "DEBT_OPEN",
            action: "DISABLE_KEYS",
          },
        })}
      />,
    );

    expect(screen.getByText("Pay-as-you-go API access is restricted")).toBeInTheDocument();
    expect(screen.getByText(/outstanding balance.*account administrator/)).toBeInTheDocument();
    expect(screen.queryByText(/\$3\.75|\$8/)).not.toBeInTheDocument();
  });

  it("ignores only the explicit evidence-pending policy status", () => {
    const evidenceOnly = resolveBillingAccountNoticeState(summary({
      creditPolicy: { status: "EVIDENCE_PENDING", action: "FAIL_CLOSED" },
    }));
    const quarantined = resolveBillingAccountNoticeState(summary({
      creditPolicy: { status: "QUARANTINED", action: "FAIL_CLOSED" },
    }));
    const restricted = resolveBillingAccountNoticeState(summary({
      creditPolicy: { status: "RESTRICTED", action: "FAIL_CLOSED" },
    }));

    expect(evidenceOnly.restricted).toBe(false);
    expect(evidenceOnly.debtOpen).toBe(false);
    expect(quarantined.restricted).toBe(true);
    expect(restricted.restricted).toBe(true);
  });

  it("renders a quarantined public access status as a real restriction", () => {
    render(
      <BillingAccountStatusNotice
        summary={summary({ accessStatus: "QUARANTINED" })}
      />,
    );

    expect(screen.getByText("Pay-as-you-go API access is restricted")).toBeInTheDocument();
    expect(screen.getByText(/requests may be rejected/i)).toBeInTheDocument();
  });

  it("does not tell an authorized owner to contact the account administrator when amounts are absent", () => {
    render(
      <BillingAccountStatusNotice
        summary={summary({
          accessStatus: "DEBT_OPEN",
        })}
      />,
    );

    expect(screen.getByText(/amount is currently unavailable.*Contact support/)).toBeInTheDocument();
    expect(screen.queryByText(/Contact the account administrator/)).not.toBeInTheDocument();
  });
});
