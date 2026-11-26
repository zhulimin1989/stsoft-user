import { describe, expect, it } from "vitest";
import {
  getVisibleBalanceCents,
  hasEnterpriseCreditLimitUi,
  isEnterpriseBillingSubject,
} from "../enterprise-credit-ui";

describe("enterprise credit UI subject guards", () => {
  it("does not expose enterprise credit UI for personal subjects", () => {
    const summary = { billingAccountType: "enterprise", creditLimitCents: 100 };
    const personalTenant = { type: "personal" } as const;

    expect(isEnterpriseBillingSubject(summary, personalTenant)).toBe(false);
    expect(hasEnterpriseCreditLimitUi(summary, personalTenant)).toBe(false);
  });

  it("uses account balance instead of total enterprise balance for personal subjects", () => {
    const summary = {
      billingAccountType: "enterprise",
      balanceCents: 4902,
      accountBalanceCents: 4802,
      creditLimitCents: 100,
    };
    const personalTenant = { type: "personal" } as const;

    expect(getVisibleBalanceCents(summary, personalTenant)).toBe(4802);
  });

  it("shows enterprise billing UI only for enterprise subjects", () => {
    const summary = { billingAccountType: "enterprise", creditLimitCents: 100 };
    const enterpriseTenant = { type: "enterprise" } as const;

    expect(isEnterpriseBillingSubject(summary, enterpriseTenant)).toBe(true);
    expect(hasEnterpriseCreditLimitUi(summary, enterpriseTenant)).toBe(true);
    expect(
      getVisibleBalanceCents(
        { ...summary, balanceCents: 4902, accountBalanceCents: 4802 },
        enterpriseTenant,
      ),
    ).toBe(4902);
  });

  it("keeps enterprise credit rows hidden when no credit limit is configured", () => {
    const summary = { billingAccountType: "enterprise", creditLimitCents: 0 };
    const enterpriseTenant = { type: "enterprise" } as const;

    expect(isEnterpriseBillingSubject(summary, enterpriseTenant)).toBe(true);
    expect(hasEnterpriseCreditLimitUi(summary, enterpriseTenant)).toBe(false);
  });
});
